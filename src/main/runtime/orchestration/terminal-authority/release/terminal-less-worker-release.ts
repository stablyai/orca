import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import { readWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import { dispatchCompletionEpoch } from '../../db/dispatch-context/dispatch-completion-epoch'
import type {
  DispatchContextRow,
  RemoteDispatchAttachmentRow,
  WorkerDispatchRow
} from '../../db/orchestration-records'

const SETTLED_DISPATCH_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'circuit_broken'
])

// Abandoned starts may still have creation in flight before a terminal handle is written.
const TERMINAL_LESS_RELEASABLE_STATES: ReadonlySet<string> = new Set(['failed', 'stopped'])

/** Serializes a repository's host scope in the same format as worker_terminal_resources.host_scope. */
export function repoWorktreeHostScope(
  repo: Pick<Repo, 'connectionId' | 'executionHostId'> | null | undefined
): string {
  const host = repo ? parseExecutionHostId(getRepoExecutionHostId(repo)) : null
  if (host?.kind === 'ssh') {
    return JSON.stringify({ kind: 'ssh', targetId: host.targetId })
  }
  if (host?.kind === 'runtime') {
    return JSON.stringify({ kind: 'runtime', hostId: host.id })
  }
  return JSON.stringify({ kind: 'local', hostId: 'local' })
}

export type CreatedWorktreeEffect = {
  createdAt: number | null
  hostScope: string | null
}

// Upper bound for pre-fix rows without effect.createdAt: only quick startup failures use completed_at so long-lived dispatches cannot claim later manual workspaces.
const LEGACY_CREATE_SETTLE_WINDOW_MS = 30_000

/** Start timestamp for a worker that created a worktree, falling back to effect/dispatch timestamps when terminal-less. */
export function resolveCreatedWorkerStartedAt(
  row: {
    dispatch_id: string
    state: string
    created_at: string
    completed_at: string | null
    host_scope: string | null
    fallback_created_at?: string | null
  },
  createdEffect: CreatedWorktreeEffect,
  terminals: { origins: ReadonlySet<string>; startedAtByOrigin: ReadonlyMap<string, number> }
): number | undefined {
  if (terminals.origins.has(row.dispatch_id)) {
    return terminals.startedAtByOrigin.get(row.dispatch_id)
  }
  const hostScope = readWorkerTerminalHostScope(createdEffect.hostScope ?? row.host_scope).kind
  if (hostScope !== 'absent' && hostScope !== 'local') {
    return undefined
  }
  if (createdEffect.createdAt !== null) {
    return createdEffect.createdAt
  }
  const createdAt =
    dispatchCompletionEpoch(row.created_at) ??
    dispatchCompletionEpoch(row.fallback_created_at ?? null)
  const completedAt = dispatchCompletionEpoch(row.completed_at)
  if (
    row.state === 'failed' &&
    createdAt !== null &&
    completedAt !== null &&
    completedAt >= createdAt &&
    completedAt - createdAt <= LEGACY_CREATE_SETTLE_WINDOW_MS
  ) {
    return completedAt
  }
  return createdAt ?? undefined
}

/** Reads the creating worktree effect for `worktreeId`, including its creation timestamp and host scope when recorded. */
export function readCreatedWorktreeEffect(
  effectsJson: string,
  worktreeId: string
): CreatedWorktreeEffect | null {
  try {
    const effects: unknown = JSON.parse(effectsJson)
    if (!Array.isArray(effects)) {
      return null
    }
    for (const effect of effects) {
      if (
        typeof effect === 'object' &&
        effect !== null &&
        'kind' in effect &&
        effect.kind === 'worktree' &&
        'id' in effect &&
        effect.id === worktreeId &&
        'action' in effect &&
        (effect.action === 'created_child' || effect.action === 'created_top_level')
      ) {
        const createdAt =
          'createdAt' in effect &&
          typeof effect.createdAt === 'number' &&
          Number.isFinite(effect.createdAt)
            ? effect.createdAt
            : null
        const hostScope =
          'hostScope' in effect && typeof effect.hostScope === 'string' ? effect.hostScope : null
        return { createdAt, hostScope }
      }
    }
    return null
  } catch {
    return null
  }
}

function startOptionsReusedTerminal(startOptionsJson: string): boolean {
  try {
    const parsed: unknown = JSON.parse(startOptionsJson)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'terminal' in parsed &&
      Boolean(parsed.terminal)
    )
  } catch {
    return false
  }
}

function remoteAttachmentOnlyReusedAgentTerminal(effectsJson: string): boolean {
  try {
    const effects: unknown = JSON.parse(effectsJson)
    if (!Array.isArray(effects)) {
      return false
    }
    let reusedAgent = false
    for (const effect of effects) {
      if (
        typeof effect === 'object' &&
        effect !== null &&
        'kind' in effect &&
        'role' in effect &&
        effect.kind === 'terminal' &&
        effect.role === 'agent'
      ) {
        if ('action' in effect && effect.action === 'reused') {
          reusedAgent = true
        } else {
          return false
        }
      }
    }
    return reusedAgent
  } catch {
    return false
  }
}

/** Extracts the structured session id recorded on a worker's terminal effect for `handle`. */
export function structuredWorkerEffectSessionId(
  effectsJson: string,
  handle: string
): string | null {
  try {
    const effects: unknown = JSON.parse(effectsJson)
    if (!Array.isArray(effects)) {
      return null
    }
    let fallback: string | null = null
    for (const effect of effects) {
      if (
        typeof effect === 'object' &&
        effect !== null &&
        'sessionId' in effect &&
        typeof effect.sessionId === 'string' &&
        effect.sessionId.length > 0
      ) {
        if ('id' in effect && effect.id === handle) {
          return effect.sessionId
        }
        fallback ??= effect.sessionId
      }
    }
    return fallback
  } catch {
    return null
  }
}

/** Whether a settled local worker without a custody row owns no terminal and can mark itself released. */
export function canReleaseWorkerWithoutOwnedTerminal(
  dispatch: DispatchContextRow,
  worker: WorkerDispatchRow,
  options?: { structuredSessionClosed?: boolean }
): boolean {
  if (!SETTLED_DISPATCH_STATUSES.has(dispatch.status)) {
    return false
  }
  // A worker that bound dispatch authority without a custody row (e.g. legacy terminal) may still run.
  if (
    dispatch.assignee_handle !== null ||
    dispatch.assignee_pane_key !== null ||
    dispatch.assignee_orca_session_id !== null ||
    dispatch.process_incarnation !== null
  ) {
    return false
  }
  if (worker.agent_terminal_handle === null) {
    return TERMINAL_LESS_RELEASABLE_STATES.has(worker.state)
  }
  if (worker.state !== 'failed') {
    return false
  }
  // Pre-handover chat sessions require caller-confirmed close/absence before clearing their handle.
  if (isStructuredWorkerHandle(worker.agent_terminal_handle)) {
    return options?.structuredSessionClosed === true
  }
  return startOptionsReusedTerminal(worker.start_options)
}

/** Whether a settled remote attachment without a custody row owns no terminal and can mark itself released. */
export function canReleaseRemoteAttachmentWithoutOwnedTerminal(
  attachment: RemoteDispatchAttachmentRow
): boolean {
  if (attachment.pane_key !== null || attachment.process_incarnation !== null) {
    return false
  }
  if (attachment.terminal_handle === null) {
    return TERMINAL_LESS_RELEASABLE_STATES.has(attachment.state)
  }
  return (
    attachment.state === 'failed' && remoteAttachmentOnlyReusedAgentTerminal(attachment.effects)
  )
}
