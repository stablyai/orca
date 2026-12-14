import { useStore } from 'zustand'
import { useShallow } from '@/store/shallow'
import { createStore } from 'zustand/vanilla'
import type { PythonEnvironment } from '../../../../../../shared/editor/notebooks/notebook-kernel-types'
import type { LiveOutputs } from './ipynb-kernel-outputs'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { isRecord } from '../document/ipynb-parse'

export type QueuedCell = { key: string; code: string }

/** A cell's latest run. Outputs live here until the open notebook writes them into its document. */
export type CellRun = LiveOutputs & {
  executionCount: number | null
  startedAt: number
  /** Null while the cell is executing. */
  finishedAt: number | null
  committed: boolean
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

export type NotebookBinding = { readonly kernelId: string; filePath: string }
type BoundNotebookSession = NotebookKernelSession & { binding: NotebookBinding }

const bindingsByKernelId = new Map<string, NotebookBinding>()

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
    return isRecord(stored)
      ? Object.fromEntries(
          Object.entries(stored).flatMap(([filePath, env]) =>
            isRecord(env) && typeof env.path === 'string' && typeof env.name === 'string'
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
  sessions: Record<string, BoundNotebookSession>
}>(() => ({ environments: loadEnvironments(), sessions: {} }))

export function getSession(filePath: string): NotebookKernelSession {
  return store.getState().sessions[filePath] ?? IDLE_SESSION
}

export function updateSession(
  filePath: string,
  update: (session: NotebookKernelSession) => Partial<NotebookKernelSession>
): void {
  store.setState(({ sessions }) => {
    const session = sessions[filePath] ?? IDLE_SESSION
    const binding = sessions[filePath]?.binding ?? {
      kernelId: createNonSecureContextUuid(),
      filePath
    }
    bindingsByKernelId.set(binding.kernelId, binding)
    return { sessions: { ...sessions, [filePath]: { ...session, ...update(session), binding } } }
  })
}

export function notebookBinding(filePath: string): NotebookBinding | undefined {
  return store.getState().sessions[filePath]?.binding
}

export function notebookBindingForKernel(kernelId: string): NotebookBinding | undefined {
  return bindingsByKernelId.get(kernelId)
}

export function dropNotebookSession(filePath: string): void {
  const { [filePath]: closed, ...sessions } = store.getState().sessions
  if (closed) {
    bindingsByKernelId.delete(closed.binding.kernelId)
    store.setState({ sessions })
  }
}

export function renameNotebookSession(from: string, to: string): void {
  const { sessions, environments } = store.getState()
  const { [from]: moved, ...rest } = sessions
  if (!moved || Object.hasOwn(sessions, to)) {
    return
  }
  moved.binding.filePath = to
  const { [from]: environment, ...otherEnvironments } = environments
  store.setState({
    sessions: { ...rest, [to]: moved },
    ...(environment ? { environments: { ...otherEnvironments, [to]: environment } } : {})
  })
  if (environment) {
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
  filePath: string,
  key: string
): { run: CellRun | undefined; queued: boolean } {
  return useStore(
    store,
    useShallow((state) => {
      const session = state.sessions[filePath] ?? IDLE_SESSION
      return { run: session.runs[key], queued: session.queue.some((cell) => cell.key === key) }
    })
  )
}

/** Finished runs whose outputs are not yet in the notebook document. */
export function useUncommittedRunKeys(filePath: string): string[] {
  return useStore(
    store,
    useShallow((state) =>
      Object.entries(state.sessions[filePath]?.runs ?? {})
        .filter(([, run]) => run.finishedAt !== null && !run.committed)
        .map(([key]) => key)
    )
  )
}

export function getCellRun(filePath: string, key: string): CellRun | undefined {
  return getSession(filePath).runs[key]
}

export function runningCellKey(session: NotebookKernelSession): string | null {
  return Object.entries(session.runs).find(([, run]) => run.finishedAt === null)?.[0] ?? null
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
