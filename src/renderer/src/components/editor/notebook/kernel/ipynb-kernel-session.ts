// @protected-copy: notebook trust and kernel setup copy.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { dirname } from '@/lib/path'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type {
  CreateVenvResult,
  KernelFrameEvent,
  KernelStartResult,
  PythonEnvironment
} from '#shared/editor/notebooks/notebook-kernel-types'
import {
  applyNotebookOutput,
  resetNotebookDisplays
} from '@/lib/editor/notebook/ipynb-display-updates'
import { resolveNotebookExecutionHost } from './ipynb-execution-host'
import { pendingEditorPathMoves } from '@/lib/editor/file-operations/editor-path-move-inflight'
import { registerNotebookKernelRename } from '@/lib/editor/notebook/ipynb-kernel-rename'
import { fenced, noticeOutput, startRun, stopRuns } from '@/lib/editor/notebook/ipynb-kernel-runs'
import {
  forEachReadySession,
  getSession,
  notebookBinding,
  notebookPathOfKernel,
  queueCells,
  removeSession,
  renameNotebookSession,
  runningCellKey,
  setEnvironment,
  store,
  updateSession,
  type KernelSetup,
  type NotebookBinding,
  type QueuedCell
} from '@/lib/editor/notebook/ipynb-kernel-store'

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
  updateSession(filePath, ({ runs }) => ({
    queue,
    runs: { ...runs, [next.key]: startRun(next.code) }
  }))
  void window.api.notebook.execute({ kernelId: binding.kernelId, code: next.code })
}

const errorDetail = (error: unknown): string => readIpcErrorDetail(error) ?? String(error)

const isCurrentStart = ({ kernelId }: NotebookBinding, startToken: symbol): boolean =>
  currentStarts.get(kernelId) === startToken

const isLocalWorkspace = (worktreeId: string): boolean =>
  resolveNotebookExecutionHost(useAppStore.getState(), worktreeId) === 'local'

/** Picks the nearest Python for a notebook that has none: a workspace env, else one on PATH. */
async function discoverEnvironment(
  binding: NotebookBinding,
  rootPath: string | null,
  startToken: symbol
): Promise<PythonEnvironment | undefined> {
  await pendingEditorPathMoves(binding.filePath, isLocalWorkspace)
  if (!isCurrentStart(binding, startToken)) {
    return undefined
  }
  const found = await window.api.notebook.listPythonEnvironments({
    filePath: binding.filePath,
    rootPath,
    runWorkspaceInterpreters: true
  })
  const recommended = found.workspace[0] ?? found.path[0]
  if (recommended && isCurrentStart(binding, startToken)) {
    setEnvironment(binding.filePath, recommended)
  }
  return recommended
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
  updateSession(filePath, ({ runs }) => ({ status: 'starting', runs: resetNotebookDisplays(runs) }))
  let result: KernelStartResult | null
  try {
    const environment =
      store.getState().environments[filePath] ??
      (await discoverEnvironment(binding, rootPath, startToken))
    // Disk is renamed before the editor: starting on the old path then would find no file.
    const renaming = pendingEditorPathMoves(binding.filePath, isLocalWorkspace)
    if (renaming) {
      await renaming
    }
    result =
      environment && isCurrentStart(binding, startToken)
        ? await window.api.notebook.startKernel({
            kernelId: binding.kernelId,
            filePath: binding.filePath,
            python: environment.path
          })
        : null
  } catch (error) {
    result = { status: 'failed', detail: errorDetail(error) }
  }
  if (!isCurrentStart(binding, startToken)) {
    return
  }
  filePath = binding.filePath
  if (!result) {
    failQueue(
      filePath,
      translate(
        'auto.components.editor.IpynbViewer.noPython',
        'Python was not found on this computer. Install it from [python.org](https://www.python.org/downloads/), then run the cell again.'
      )
    )
    return
  }
  if (result.status === 'ready') {
    updateSession(filePath, () => ({ status: 'ready', setup: null }))
    pump(filePath)
  } else if (result.status === 'missing-ipykernel') {
    const base = store.getState().environments[filePath]
    updateSession(filePath, () => ({
      status: 'off',
      setup: base
        ? { base, offer: result.externallyManaged ? 'venv' : 'install', phase: 'idle', error: null }
        : null
    }))
  } else {
    failQueue(
      filePath,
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
  updateSession(filePath, (session) => ({ queue: queueCells(session, cells) }))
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
  const session = getSession(filePath)
  const key = runningCellKey(session)
  // The running cell can catch KeyboardInterrupt and finish successfully.
  if (session.queue.length > 0) {
    updateSession(filePath, () => ({ queue: [] }))
  }
  if (!binding || key === null) {
    return
  }
  void window.api.notebook.interrupt({ kernelId: binding.kernelId })
  // A rerun of the same cell reuses its key, so match the execution by its start time.
  const { startedAt } = session.runs[key]
  setTimeout(() => {
    const run = getSession(binding.filePath).runs[key]
    if (run?.startedAt === startedAt && run.finishedAt === null) {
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

function handleFrame({ kernelId, frame }: KernelFrameEvent): void {
  const filePath = notebookPathOfKernel(kernelId)
  if (filePath === undefined) {
    return
  }
  const session = getSession(filePath)
  if (frame.type === 'exit') {
    const died = translate('auto.components.editor.IpynbViewer.kernelDied', 'The kernel died.')
    updateSession(filePath, (current) => ({
      ...stopRuns(current, [noticeOutput(died + fenced(frame.detail))]),
      status: 'dead'
    }))
    return
  }
  const key = runningCellKey(session)
  if (key === null) {
    return
  }
  if (frame.type === 'done') {
    updateSession(filePath, ({ queue, runs }) => ({
      // Like Jupyter, an error (including an interrupt) cancels the cells queued after it.
      queue: frame.status === 'ok' ? queue : [],
      interruptStalled: false,
      runs: {
        ...runs,
        [key]: { ...runs[key], executionCount: frame.execution_count, finishedAt: Date.now() }
      }
    }))
    pump(filePath)
    return
  }
  const runs = applyNotebookOutput(session.runs, key, frame.type, frame.content)
  if (runs !== session.runs) {
    updateSession(filePath, () => ({ runs }))
  }
}

// Subscribe lazily with the notebook viewer, which owns kernel sessions.
window.api.notebook.onKernelFrame(handleFrame)
window.api?.notebook?.onBackendDisconnected?.(() =>
  forEachReadySession(({ kernelId }) =>
    handleFrame({ kernelId, frame: { type: 'exit', detail: '' } })
  )
)
registerNotebookKernelRename((state, rekeys) => {
  for (const { oldFileId, oldFilePath, newFilePath, newLanguage } of rekeys) {
    const file = state.openFiles.find(({ id }) => id === oldFileId)
    // A move to another folder still stops the kernel: its working directory would be wrong.
    if (
      file &&
      newLanguage === 'notebook' &&
      normalizeRuntimePathForComparison(dirname(oldFilePath)) ===
        normalizeRuntimePathForComparison(dirname(newFilePath)) &&
      resolveNotebookExecutionHost(state, file.worktreeId) === 'local'
    ) {
      renameNotebookSession(oldFilePath, newFilePath)
    }
  }
})
// A kernel shuts down once its notebook's tab closes, however it closed.
useAppStore.subscribe((state, previous) => {
  if (state.openFiles === previous.openFiles) {
    return
  }
  for (const [filePath, { binding }] of Object.entries(store.getState().sessions)) {
    // Why: a same-path notebook on another host must not keep this kernel alive.
    const open = state.openFiles.some(
      (file) =>
        file.filePath === filePath &&
        resolveNotebookExecutionHost(state, file.worktreeId) !== 'remote'
    )
    if (!open) {
      currentStarts.delete(binding.kernelId)
      void window.api.notebook.shutdownKernel({ kernelId: binding.kernelId })
      removeSession(binding)
    }
  }
})
