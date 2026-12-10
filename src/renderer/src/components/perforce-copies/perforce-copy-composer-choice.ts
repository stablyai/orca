import { create } from 'zustand'
import { useAppStore } from '@/store'
import { perforceProjectTarget } from '@/lib/perforce-workspace-target'
import { findPerforceProjectRow } from '@/lib/perforce-project-row'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isPerforceRepo } from '../../../../shared/repository/repo-kind'
import type {
  WorkspaceCopyIpcResult,
  WorkspaceCopyReadiness,
  WorkspaceCopyStreamChoice
} from '../../../../shared/perforce/workspace-copy/workspace-copy-types'
import { runPerforceCopyOperation } from '../../runtime/runtime-perforce-client'

/**
 * A Perforce project's create choice: the stream to branch from, and whether a copy can be made
 * here (null until the host answers).
 */
export type PerforceCopyComposerChoice = {
  stream: WorkspaceCopyStreamChoice
  ready: boolean | null
}

type PerforceCopyComposerChoiceState = {
  /** Per Perforce project on its host, for this session; set once the composer shows that project. */
  byRepo: Record<string, PerforceCopyComposerChoice>
  setChoice: (key: string, patch: Partial<PerforceCopyComposerChoice>) => void
}

/** The stream the composer shows for a project nobody has picked one for. */
const DEFAULT_STREAM: WorkspaceCopyStreamChoice = { kind: 'child' }

/** Keys a project's choice by its host too: one project id can be registered on several hosts. */
export function perforceCopyChoiceKey(repoId: string, hostId: string | null | undefined): string {
  return `${hostId ?? ''}|${repoId}`
}

export const usePerforceCopyComposerChoiceStore = create<PerforceCopyComposerChoiceState>()(
  (set) => ({
    byRepo: {},
    setChoice: (key, patch) =>
      set((state) => {
        const current: PerforceCopyComposerChoice | undefined = state.byRepo[key]
        return {
          byRepo: {
            ...state.byRepo,
            [key]: { ...(current ?? { stream: DEFAULT_STREAM, ready: null }), ...patch }
          }
        }
      })
  })
)

const readinessChecks = new Map<string, Promise<WorkspaceCopyIpcResult<WorkspaceCopyReadiness>>>()

/** Asks the project's host whether it can make a copy; the composer and a create share a check in flight. */
export function checkPerforceCopyReadiness(
  repoId: string,
  hostId: ExecutionHostId | null | undefined,
  options: { wake?: boolean } = {}
): Promise<WorkspaceCopyIpcResult<WorkspaceCopyReadiness>> {
  const key = perforceCopyChoiceKey(repoId, hostId)
  const inFlight = readinessChecks.get(key)
  if (inFlight) {
    return inFlight
  }
  const check = runPerforceCopyOperation(
    perforceProjectTarget(repoId, hostId ?? null),
    'copyReadiness',
    {},
    options
  )
    .then((result) => {
      // Why null on failure: only the host's answer says it cannot copy, so a create checks again.
      usePerforceCopyComposerChoiceStore
        .getState()
        .setChoice(key, { ready: result.ok ? result.value.ready : null })
      return result
    })
    .finally(() => readinessChecks.delete(key))
  readinessChecks.set(key, check)
  return check
}

/** Every project's choice as the composer shows it now; a submit takes it before the composer can close. */
export function snapshotPerforceCopyChoices(): Readonly<
  Record<string, PerforceCopyComposerChoice>
> {
  return usePerforceCopyComposerChoiceStore.getState().byRepo
}

/**
 * The copy to make for a create in `repoId`: a Perforce project's workspaces are copies, as Git
 * projects' are worktrees. Undefined for other projects, and when the host answers that it cannot
 * make a copy (the workspace then shares the project folder, which the composer says). Throws when
 * the host does not answer: a create the user meant to isolate must not share the folder silently.
 * `submitted` is snapshotPerforceCopyChoices() from the submit, so the stream is the one it showed.
 */
export async function resolvePerforceCopyComposerChoice(
  repoId: string,
  hostId?: ExecutionHostId | null,
  submitted?: Readonly<Record<string, PerforceCopyComposerChoice>>
): Promise<{ stream: WorkspaceCopyStreamChoice } | undefined> {
  const state = useAppStore.getState()
  const repo = findPerforceProjectRow(state.repos, repoId, hostId)
  if (!repo || !isPerforceRepo(repo)) {
    return undefined
  }
  const key = perforceCopyChoiceKey(repoId, hostId)
  const choiceNow = () => usePerforceCopyComposerChoiceStore.getState().byRepo[key]
  // Why before any await: once the composer hands off, another composer can change this choice.
  const stream = (submitted ?? snapshotPerforceCopyChoices())[key]?.stream ?? DEFAULT_STREAM
  // Why: a create submitted before the host answered, or while it re-checks, waits for it, so a host
  // that cannot copy gets a shared-folder workspace instead of a create that fails.
  await readinessChecks.get(key)
  if ((choiceNow()?.ready ?? null) === null) {
    const recheck = await checkPerforceCopyReadiness(repoId, hostId, { wake: true })
    if (!recheck.ok) {
      throw new Error(
        `Could not check this host for Perforce copies, so nothing was created: ${recheck.error}`
      )
    }
  }
  const choice = choiceNow()
  return choice?.ready ? { stream } : undefined
}
