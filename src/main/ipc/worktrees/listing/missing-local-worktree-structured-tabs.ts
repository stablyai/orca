import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { withoutWslMoveFrozenOwners } from '../../../persistence/restoring-sessions/session-owner-removal'
import type { Store } from '../../../persistence/loading-store/store'
import { observeStructuredSession } from '../../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  retireStructuredSessionTabsForWorktree,
  type StructuredSessionInWorkspace,
  type StructuredWorktreeSweepRuntime
} from '../../../runtime/workspaces/removal/structured-session-worktree-teardown'

type Candidate = { session: StructuredSessionInWorkspace; worktreeId: string; pathValue: string }
type TabPruneStore = Partial<Pick<Store, 'selectRemovableLocalWorktreeOwnersForRepo'>>

let registeredRuntime: StructuredWorktreeSweepRuntime | undefined

export function setMissingWorktreeStructuredTabRuntime(
  runtime: StructuredWorktreeSweepRuntime | undefined
): void {
  registeredRuntime = runtime
}

function filterEligible(
  store: TabPruneStore,
  repoId: string,
  candidates: readonly Candidate[],
  platform: NodeJS.Platform
): Candidate[] {
  const host = getStructuredAgentSessionHost()
  if (!host || !store.selectRemovableLocalWorktreeOwnersForRepo) {
    return []
  }
  const detached = candidates.filter(({ session: { sessionId }, worktreeId }) => {
    const loc = host.deps.store.getConversation(sessionId)?.location
    return (
      host.isSessionTabVisible(sessionId) &&
      loc?.executionHostId === LOCAL_EXECUTION_HOST_ID &&
      loc.workspaceKind === 'git-worktree' &&
      loc.wslDistro === null &&
      loc.workspaceId === worktreeId &&
      observeStructuredSession(sessionId).status !== 'live' &&
      !host.reads?.agentStarting?.(sessionId)
    )
  })
  if (detached.length === 0) {
    return []
  }
  const unfrozen = withoutWslMoveFrozenOwners(new Set(detached.map((c) => c.worktreeId)))
  const removable = new Set(
    store.selectRemovableLocalWorktreeOwnersForRepo(repoId, [...unfrozen], platform)
  )
  return detached.filter((c) => removable.has(c.worktreeId))
}

/** Collect visible, detached local git-worktree chat tabs absent from the authoritative Git scan. */
export function collectMissingWorktreeStructuredTabCandidates(
  store: TabPruneStore,
  repoId: string,
  isProbeable: (worktreeId: string) => string | null,
  platform: NodeJS.Platform
): Candidate[] {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return []
  }
  const raw: Candidate[] = []
  for (const sessionId of host.deps.store.listVisibleSessionIds()) {
    const record = host.deps.store.getConversation(sessionId)
    const pathValue = record ? isProbeable(record.location.workspaceId) : null
    if (record && pathValue) {
      raw.push({
        session: { sessionId, agent: record.provider },
        worktreeId: record.location.workspaceId,
        pathValue
      })
    }
  }
  return filterEligible(store, repoId, raw, platform)
}

/** Re-verify location, ownership and liveness after async probes, then hide durable tabs while preserving journals. */
export async function retireMissingWorktreeStructuredTabs(
  store: TabPruneStore,
  repoId: string,
  candidates: readonly Candidate[],
  platform: NodeJS.Platform,
  runtime?: StructuredWorktreeSweepRuntime
): Promise<string[]> {
  const eligible = filterEligible(store, repoId, candidates, platform)
  if (eligible.length === 0) {
    return []
  }
  await retireStructuredSessionTabsForWorktree(
    eligible.map((c) => c.session),
    runtime ?? registeredRuntime
  )
  const host = getStructuredAgentSessionHost()
  return [
    ...new Set(
      eligible
        .filter((c) => !host?.isSessionTabVisible(c.session.sessionId))
        .map((c) => c.worktreeId)
    )
  ]
}
