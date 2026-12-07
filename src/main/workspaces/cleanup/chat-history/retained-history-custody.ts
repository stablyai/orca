import { stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseIsReleased } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import {
  collectWorktreeBotItemsCleanupQuery,
  readBotItemsCleanupHolds
} from '../workspace-cleanup-bot-item-holds'
import {
  hasBotOrchestrationHold,
  readBotOrchestrationSnapshot,
  type BotOrchestrationSnapshot
} from '../workspace-cleanup-bot-orchestration'
import { summaryHostId } from '../workspace-cleanup-folder-membership'
import { listWorkspaceCleanupOwnedRepos } from '../workspace-cleanup-host-evidence'

const WORKTREE_LIMIT = 100_000

export const historyWorktreeInventory = (runtime: OrcaRuntimeService, targetId?: string) =>
  runtime.getWorktreePs(WORKTREE_LIMIT, true, false, targetId)

export function isIdleRetainedWorktree(row: RuntimeWorktreePsSummary): boolean {
  return (
    summaryHostId(row) === LOCAL_EXECUTION_HOST_ID &&
    row.workspaceKind !== 'folder-workspace' &&
    !row.removing &&
    !row.removalRecorded &&
    !row.hasAttachedPty &&
    row.liveTerminalCount === 0 &&
    (row.unverifiableTerminalCount ?? 0) === 0 &&
    !row.agents.some(
      (agent) => agent.state === 'working' || agent.state === 'blocked' || agent.state === 'waiting'
    )
  )
}

/** Mirrors the workspace removal gate, including item writes that race the asynchronous read. */
export async function canRetireWorkspaceHistory(args: {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  worktree: RuntimeWorktreePsSummary
  records: () => AgentSessionRecord[]
  signal?: AbortSignal
}): Promise<boolean> {
  const { runtime, store, worktree, records, signal } = args
  const repos = listWorkspaceCleanupOwnedRepos(store)
  if (
    signal?.aborted ||
    (worktree.botHome && !store.getBots && !store.getBotsIncludingPending) ||
    !repos.has(worktree.repoId) ||
    !(await stat(worktree.path).then(
      (value) => value.isDirectory(),
      () => false
    ))
  ) {
    return false
  }
  const readOrchestration = () =>
    readBotOrchestrationSnapshot({
      getOrchestrationDb: () => runtime.getExistingOrchestrationDb(),
      worktreeIds: [worktree.worktreeId],
      bots: [],
      records: null
    })
  const held = (snapshot: BotOrchestrationSnapshot) =>
    snapshot.status === 'unverified' ||
    (snapshot.status === 'ok' &&
      hasBotOrchestrationHold(snapshot.byWorktreeId.get(worktree.worktreeId)))
  const queryFor = (orchestrationSnapshot: BotOrchestrationSnapshot) => {
    const workspaceRecords = records().filter(
      ({ location }) =>
        normalizeExecutionHostId(location.executionHostId) === LOCAL_EXECUTION_HOST_ID &&
        location.workspaceId === worktree.worktreeId
    )
    if (workspaceRecords.some((record) => !agentSessionLeaseIsReleased(record.lease))) {
      return null
    }
    return {
      ...collectWorktreeBotItemsCleanupQuery({
        store,
        prCache: store.getGitHubCache().pr,
        worktrees: [worktree],
        repos,
        orchestrationSnapshot
      }),
      sessionIds: workspaceRecords.map(({ sessionId }) => sessionId).sort()
    }
  }
  const initial = readOrchestration()
  const query = held(initial) ? null : queryFor(initial)
  if (!query) {
    return false
  }
  const itemHost = runtime.botItems
  const itemWrites = itemHost?.itemWrites.value
  const items = await readBotItemsCleanupHolds({
    ...query,
    existingStore: itemHost ? () => itemHost.existingStore(false) : undefined
  })
  if (
    signal?.aborted ||
    items.status === 'unverified' ||
    (items.status === 'ok' &&
      (items.dispatches.size > 0 ||
        items.prsLower.size > 0 ||
        items.automations.size > 0 ||
        items.heldWorktreePaths.size > 0 ||
        (items.sessionIds?.size ?? 0) > 0))
  ) {
    return false
  }
  const current = readOrchestration()
  return (
    !held(current) &&
    runtime.botItems === itemHost &&
    itemHost?.itemWrites.value === itemWrites &&
    JSON.stringify(query) === JSON.stringify(queryFor(current))
  )
}
