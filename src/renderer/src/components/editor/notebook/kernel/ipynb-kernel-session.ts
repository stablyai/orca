// @protected-copy: notebook trust and kernel setup copy.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type {
  CreateVenvResult,
  KernelStartResult,
  MissingNotebookPath,
  PythonEnvironment
} from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import { observeNotebookKernels, pendingNotebookPathMove } from './ipynb-kernel-lifetime'
import { applyNotebookFrame, fenced, noticeOutput, startRun, stopRuns } from './ipynb-kernel-runs'
import {
  getSession,
  notebookBinding,
  runningCellKey,
  setEnvironment,
  store,
  updateSession,
  type KernelSetup,
  type NotebookBinding,
  type QueuedCell
} from './ipynb-kernel-store'

const INTERRUPT_STALL_MS = 10_000
const currentStarts = new Map<string, symbol>()

/** Reports a failure in the first queued cell (a toast when nothing was queued) and drops the queue. */
function failQueue(filePath: string, message: string, detail = ''): void {
  const [head] = getSession(filePath).queue
  if (!head) {
    toast.error(message, { description: detail.slice(-500) })
  }
  updateSession(filePath, ({ runs }) => ({
    status: 'off',
    queue: [],
    setup: null,
    runs: head
      ? {
          ...runs,
          [head.key]: {
            ...startRun(),
            outputs: [noticeOutput(message + fenced(detail))],
            finishedAt: Date.now()
          }
        }
      : runs
  }))
}

function pump(filePath: string): void {
  const binding = notebookBinding(filePath)
  const session = getSession(filePath)
  const [next, ...queue] = session.queue
  if (!binding || session.status !== 'ready' || !next || runningCellKey(session) !== null) {
    return
  }
  updateSession(filePath, ({ runs }) => ({ queue, runs: { ...runs, [next.key]: startRun() } }))
  void window.api.notebook.execute({ kernelId: binding.kernelId, code: next.code })
}

const isCurrentStart = (binding: NotebookBinding, startToken: symbol): boolean =>
  currentStarts.get(binding.kernelId) === startToken

/** Picks the nearest Python for a notebook that has none: a workspace env, else one on PATH. */
async function discoverEnvironment(
  binding: NotebookBinding,
  rootPath: string | null,
  startToken: symbol
): Promise<PythonEnvironment | MissingNotebookPath | undefined> {
  const found = await window.api.notebook.listPythonEnvironments({
    filePath: binding.filePath,
    rootPath,
    runWorkspaceInterpreters: true
  })
  if ('status' in found) {
    return found
  }
  const recommended = found.workspace[0] ?? found.path[0]
  if (recommended && isCurrentStart(binding, startToken)) {
    setEnvironment(binding.filePath, recommended)
  }
  return recommended
}

async function requestStart(
  binding: NotebookBinding,
  rootPath: string | null,
  startToken: symbol
): Promise<KernelStartResult | null> {
  try {
    const { environments } = store.getState()
    const environment = Object.hasOwn(environments, binding.filePath)
      ? environments[binding.filePath]
      : await discoverEnvironment(binding, rootPath, startToken)
    if (environment && 'status' in environment) {
      return environment
    }
    return environment && isCurrentStart(binding, startToken)
      ? await window.api.notebook.startKernel({
          kernelId: binding.kernelId,
          filePath: binding.filePath,
          python: environment.path
        })
      : null
  } catch (error) {
    return { status: 'failed', detail: errorDetail(error) }
  }
}

/** Gate the single kernel-start path on notebook trust. */
async function start(filePath: string, rootPath: string | null = null): Promise<void> {
  const binding = notebookBinding(filePath)
  if (!binding || !getSession(filePath).trusted) {
    return
  }
  const startToken = Symbol()
  currentStarts.set(binding.kernelId, startToken)
  // Set starting before awaiting discovery so concurrent runs queue instead of launching duplicate kernels.
  updateSession(filePath, () => ({ status: 'starting' }))
  let result = await requestStart(binding, rootPath, startToken)
  while (result?.status === 'missing-notebook' && isCurrentStart(binding, startToken)) {
    if (result.filePath === binding.filePath) {
      // The disk rename can finish before the editor accepts the new path.
      const move = pendingNotebookPathMove(result.filePath)
      if (move) {
        await move
      }
    }
    if (result.filePath === binding.filePath || !isCurrentStart(binding, startToken)) {
      break
    }
    result = await requestStart(binding, rootPath, startToken)
  }
  if (!isCurrentStart(binding, startToken)) {
    return
  }
  const currentPath = binding.filePath
  if (result?.status === 'cancelled') {
    updateSession(currentPath, (session) => ({
      ...stopRuns(session),
      status: session.status === 'dead' ? 'dead' : 'off',
      setup: null
    }))
    return
  }
  if (!result) {
    failQueue(
      currentPath,
      translate(
        'auto.components.editor.IpynbViewer.noPython',
        'Python was not found on this computer. Install it from [python.org](https://www.python.org/downloads/), then run the cell again.'
      )
    )
    return
  }
  if (result.status === 'ready') {
    updateSession(currentPath, () => ({ status: 'ready', setup: null }))
    pump(currentPath)
  } else if (result.status === 'missing-ipykernel') {
    const base = store.getState().environments[currentPath]
    updateSession(currentPath, () => ({
      status: 'off',
      setup: base
        ? { base, offer: result.externallyManaged ? 'venv' : 'install', phase: 'idle', error: null }
        : null
    }))
  } else {
    failQueue(
      currentPath,
      translate(
        'auto.components.editor.IpynbViewer.kernelStartFailed',
        'The kernel failed to start.'
      ),
      result.detail
    )
  }
}

export function trustNotebook(filePath: string): void {
  updateSession(filePath, () => ({ trusted: true }))
}

/** Queues cells to run, starting a kernel in the nearest Python when there is none. */
export async function runCells(
  filePath: string,
  cells: QueuedCell[],
  rootPath: string | null
): Promise<void> {
  updateSession(filePath, (session) => {
    const running = runningCellKey(session)
    const fresh = cells.filter(
      (cell) => cell.key !== running && !session.queue.some((queued) => queued.key === cell.key)
    )
    return { queue: [...session.queue, ...fresh] }
  })
  const { status, setup } = getSession(filePath)
  if (status === 'ready') {
    pump(filePath)
    return
  }
  if (status === 'starting' || setup) {
    return
  }
  await start(filePath, rootPath)
}

export function restartKernel(filePath: string): void {
  updateSession(filePath, stopRuns)
  void start(filePath)
}

/** Switching interpreters restarts a running kernel; before trust it only records the choice. */
export function selectEnvironment(filePath: string, environment: PythonEnvironment): void {
  setEnvironment(filePath, environment)
  // A pick replaces an open setup prompt; the new env reopens it if it lacks ipykernel too.
  updateSession(filePath, ({ setup }) => ({ setup: setup?.phase === 'idle' ? null : setup }))
  if (getSession(filePath).status === 'off') {
    void start(filePath)
  } else {
    restartKernel(filePath)
  }
}

export function interruptKernel(filePath: string): void {
  const binding = notebookBinding(filePath)
  if (!binding) {
    return
  }
  void window.api.notebook.interrupt({ kernelId: binding.kernelId })
  const session = getSession(filePath)
  const key = runningCellKey(session)
  if (key === null) {
    return
  }
  // A rerun of the same cell reuses its key, so match the execution by its start time.
  const { startedAt } = session.runs[key]
  setTimeout(() => {
    const run = getSession(binding.filePath).runs[key]
    if (
      notebookBinding(binding.filePath) === binding &&
      run?.startedAt === startedAt &&
      run.finishedAt === null
    ) {
      updateSession(binding.filePath, () => ({ interruptStalled: true }))
    }
  }, INTERRUPT_STALL_MS)
}

function enterSetupPhase(filePath: string, phase: KernelSetup['phase']): KernelSetup | null {
  const current = getSession(filePath).setup
  if (!current) {
    return null
  }
  const setup: KernelSetup = { ...current, phase, error: null }
  updateSession(filePath, () => ({ setup }))
  return setup
}

function isShowing(filePath: string, setup: KernelSetup): boolean {
  return getSession(filePath).setup === setup
}

function failSetup(filePath: string, detail: string): void {
  updateSession(filePath, ({ setup }) => ({
    setup: setup && { ...setup, phase: 'idle', error: detail }
  }))
}

function errorDetail(error: unknown): string {
  return readIpcErrorDetail(error) ?? String(error)
}

export async function installIpykernel(filePath: string): Promise<void> {
  const binding = notebookBinding(filePath)
  const setup = enterSetupPhase(filePath, 'installing')
  if (!binding || !setup) {
    return
  }
  const result = await window.api.notebook
    .installIpykernel({ python: setup.base.path })
    .catch((error: unknown) => ({ ok: false, detail: errorDetail(error) }))
  filePath = binding.filePath
  if (!isShowing(filePath, setup)) {
    return
  }
  if (result.ok) {
    await start(filePath)
  } else {
    failSetup(filePath, result.detail)
  }
}

export async function createVirtualEnvironment(
  filePath: string,
  rootPath: string | null
): Promise<void> {
  const binding = notebookBinding(filePath)
  const setup = enterSetupPhase(filePath, 'creating-venv')
  if (!binding || !setup) {
    return
  }
  const result: CreateVenvResult = await window.api.notebook
    .createVenv({ filePath, rootPath, python: setup.base.path })
    .catch((error: unknown) => ({ ok: false, detail: errorDetail(error) }))
  filePath = binding.filePath
  if (!isShowing(filePath, setup)) {
    return
  }
  if (result.ok) {
    selectEnvironment(filePath, result.environment)
  } else {
    failSetup(filePath, result.detail)
  }
}

export function offerVirtualEnvironment(filePath: string, base: PythonEnvironment): void {
  updateSession(filePath, () => ({ setup: { base, offer: 'venv', phase: 'idle', error: null } }))
}

/** Cancel setup and drop cells waiting for an unstarted kernel. */
export function cancelSetup(filePath: string): void {
  updateSession(filePath, ({ status, queue }) => ({
    setup: null,
    queue: status === 'off' ? [] : queue
  }))
}

observeNotebookKernels(
  (filePath, frame) => applyNotebookFrame(filePath, frame, pump),
  (kernelId) => currentStarts.delete(kernelId)
)
