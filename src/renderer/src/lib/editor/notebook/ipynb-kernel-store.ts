import { useStore } from 'zustand'
import { useShallow } from '@/store/shallow'
import { createStore } from 'zustand/vanilla'
import type { PythonEnvironment } from '#shared/editor/notebooks/notebook-kernel-types'
import type { CommittedDisplays } from './ipynb-display-updates'
import type { LiveOutputs } from './ipynb-kernel-outputs'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { isPlainRecord } from '#shared/validation/plain-record'

export type QueuedCell = { key: string; code: string }

/** A cell's latest run. Outputs live here until the open notebook writes them into its document. */
export type CellRun = LiveOutputs & {
  /** Unset for Orca's own notices, which execute nothing. */
  code?: string
  executionCount: number | null
  startedAt: number
  /** Null while the cell is executing. */
  finishedAt: number | null
  committed: boolean
  /** Displays of a committed run that later cells can still update. */
  displays?: CommittedDisplays
}

type KernelStatus = 'off' | 'starting' | 'ready' | 'dead'

/** Getting ipykernel into a Python; while set, the setup dialog is open and cells wait. */
export type KernelSetup = {
  /** The interpreter missing ipykernel, or the base of the new `.venv`. */
  base: PythonEnvironment
  /** `venv` when pip refuses to install into `base` (PEP 668), or the user asked for one. */
  offer: 'install' | 'venv'
  phase: 'idle' | 'installing' | 'creating-venv'
  error: string | null
}

export type NotebookKernelSession = {
  trusted: boolean
  status: KernelStatus
  /** Cells waiting for the kernel; the executing cell is the run with no `finishedAt`. */
  queue: QueuedCell[]
  runs: Record<string, CellRun>
  interruptStalled: boolean
  setup: KernelSetup | null
}

/** The notebook a kernel belongs to; a rename moves `filePath`, so awaiting code reads it again. */
export type NotebookBinding = { readonly kernelId: string; filePath: string }

const IDLE_SESSION: NotebookKernelSession = {
  trusted: false,
  status: 'off',
  queue: [],
  runs: {},
  interruptStalled: false,
  setup: null
}
const ENVIRONMENTS_STORAGE_KEY = 'orca.notebookPythonEnvironments'

function loadEnvironments(): Record<string, PythonEnvironment> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(ENVIRONMENTS_STORAGE_KEY) ?? '{}')
    return isPlainRecord(stored)
      ? Object.fromEntries(
          Object.entries(stored).flatMap(([filePath, env]) =>
            isPlainRecord(env) && typeof env.path === 'string' && typeof env.name === 'string'
              ? [
                  [
                    filePath,
                    typeof env.version === 'string'
                      ? { path: env.path, name: env.name, version: env.version }
                      : { path: env.path, name: env.name }
                  ]
                ]
              : []
          )
        )
      : {}
  } catch {
    return {}
  }
}

export const store = createStore<{
  /** The interpreter chosen per notebook, remembered in Orca rather than in the .ipynb. */
  environments: Record<string, PythonEnvironment>
  sessions: Record<string, NotebookKernelSession & { binding: NotebookBinding }>
}>(() => ({ environments: loadEnvironments(), sessions: {} }))

// Another window saved a choice: read it, or this window's next save would drop it.
window.addEventListener('storage', ({ key }) => {
  if (key === ENVIRONMENTS_STORAGE_KEY) {
    // A live kernel, or one waiting on ipykernel setup, still uses the Python chosen here.
    const inUse = Object.entries(store.getState().environments).filter(([filePath]) => {
      const { status, setup } = getSession(filePath)
      return status !== 'off' || setup
    })
    store.setState({ environments: { ...loadEnvironments(), ...Object.fromEntries(inUse) } })
  }
})

/** Every session's binding by kernel, so a kernel frame finds its notebook without a scan. */
const bindingsByKernel = new Map<string, NotebookBinding>()

export function getSession(filePath: string): NotebookKernelSession {
  return store.getState().sessions[filePath] ?? IDLE_SESSION
}

export function forEachReadySession(fn: (binding: NotebookBinding) => void): void {
  for (const session of Object.values(store.getState().sessions)) {
    if (session.status === 'ready') {
      fn(session.binding)
    }
  }
}

function createBinding(filePath: string): NotebookBinding {
  const binding = { kernelId: createNonSecureContextUuid(), filePath }
  bindingsByKernel.set(binding.kernelId, binding)
  return binding
}

export function updateSession(
  filePath: string,
  update: (session: NotebookKernelSession) => Partial<NotebookKernelSession>
): void {
  store.setState(({ sessions }) => {
    const session = sessions[filePath] ?? { ...IDLE_SESSION, binding: createBinding(filePath) }
    return { sessions: { ...sessions, [filePath]: { ...session, ...update(session) } } }
  })
}

export function notebookBinding(filePath: string): NotebookBinding | undefined {
  return store.getState().sessions[filePath]?.binding
}

export function notebookPathOfKernel(kernelId: string): string | undefined {
  return bindingsByKernel.get(kernelId)?.filePath
}

export function removeSession({ kernelId, filePath }: NotebookBinding): void {
  bindingsByKernel.delete(kernelId)
  store.setState(({ sessions }) => {
    const { [filePath]: _closed, ...rest } = sessions
    return { sessions: rest }
  })
}

/** Moves a renamed notebook's session and chosen Python to its new path. */
export function renameNotebookSession(from: string, to: string): void {
  const { sessions, environments } = store.getState()
  if (from === to || Object.hasOwn(sessions, to)) {
    return
  }
  if (sessions[from]) {
    const { [from]: moved, ...rest } = sessions
    moved.binding.filePath = to
    store.setState({ sessions: { ...rest, [to]: moved } })
  }
  if (environments[from]) {
    const { [from]: environment, ...others } = environments
    store.setState({ environments: { ...others, [to]: environment } })
    saveEnvironments()
  }
}

/** Kernel-level state; excludes run outputs so streaming output re-renders only its own cell. */
export function useNotebookKernelState(filePath: string) {
  return useStore(
    store,
    useShallow((state) => {
      const session = state.sessions[filePath] ?? IDLE_SESSION
      return {
        environment: state.environments[filePath] ?? null,
        status: session.status,
        trusted: session.trusted,
        busy: session.queue.length > 0 || runningCellKey(session) !== null,
        interruptStalled: session.interruptStalled,
        setup: session.setup
      }
    })
  )
}

export function useCellRun(
  filePath: string | null,
  key: string
): { run: CellRun | undefined; queued: boolean } {
  return useStore(
    store,
    useShallow((state) => {
      const session = state.sessions[filePath ?? ''] ?? IDLE_SESSION
      return { run: session.runs[key], queued: session.queue.some((cell) => cell.key === key) }
    })
  )
}

/** Finished runs whose outputs or display updates are not yet in the notebook document. */
export function uncommittedRuns(session: NotebookKernelSession): [string, CellRun][] {
  return Object.entries(session.runs).filter(([, run]) => run.finishedAt !== null && !run.committed)
}

/** Runs to write now; display updates alone wait until the kernel goes idle. */
export function useUncommittedRunKeys(filePath: string | null): string[] {
  return useStore(
    store,
    useShallow((state) => {
      const session = state.sessions[filePath ?? ''] ?? IDLE_SESSION
      const runs = uncommittedRuns(session)
      // Why: a display can update many times a second, and each write rebuilds the whole document.
      return runs.some(([, run]) => !run.displays) || runningCellKey(session) === null
        ? runs.map(([key]) => key)
        : []
    })
  )
}

export function runningCellKey(session: NotebookKernelSession): string | null {
  return Object.entries(session.runs).find(([, run]) => run.finishedAt === null)?.[0] ?? null
}

/** Queues cells. One already waiting or executing keeps its place and reruns only with new code. */
export function queueCells(session: NotebookKernelSession, cells: QueuedCell[]): QueuedCell[] {
  const running = runningCellKey(session)
  const queue = new Map(session.queue.map((cell) => [cell.key, cell]))
  for (const cell of cells) {
    queue.set(cell.key, cell)
  }
  const rerun = running === null ? undefined : queue.get(running)
  if (rerun) {
    queue.delete(rerun.key)
    if (rerun.code !== session.runs[rerun.key].code) {
      return [rerun, ...queue.values()]
    }
  }
  return [...queue.values()]
}

export function setEnvironment(filePath: string, environment: PythonEnvironment): void {
  store.setState(({ environments }) => ({
    environments: { ...environments, [filePath]: environment }
  }))
  saveEnvironments()
}

/** Adds each re-keyed choice beside its source, never over an existing one. Throws when unsaved. */
export function copyEnvironments(
  copyOf: (filePath: string, environment: PythonEnvironment) => [string, PythonEnvironment] | null
): boolean {
  const { environments } = store.getState()
  const added: Record<string, PythonEnvironment> = {}
  for (const [filePath, environment] of Object.entries(environments)) {
    const copy = copyOf(filePath, environment)
    if (copy && !Object.hasOwn(environments, copy[0]) && !Object.hasOwn(added, copy[0])) {
      added[copy[0]] = copy[1]
    }
  }
  if (Object.keys(added).length === 0) {
    return false
  }
  store.setState({ environments: { ...environments, ...added } })
  if (!saveEnvironments()) {
    throw new Error('notebook_environments_not_saved')
  }
  return true
}

function saveEnvironments(): boolean {
  try {
    localStorage.setItem(ENVIRONMENTS_STORAGE_KEY, JSON.stringify(store.getState().environments))
    return true
  } catch {
    // Storage full or unavailable: the choice still holds for this session.
    return false
  }
}
