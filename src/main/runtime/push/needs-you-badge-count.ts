// Counts items on this host that need the owner for the mobile app icon badge.
import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  AGENT_STATUS_STALE_AFTER_MS,
  agentStatusEvidenceObservedAt,
  isAgentStatusFresh
} from '../../../shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { BotNeedsYouCounts } from '../../../shared/bots/bot-change-scope'
import type { AgentPaneChange } from '../../agent-hooks/observations/agent-transition-detector'

export type NeedsYouBadgeSource = {
  getAgentStatusSnapshotFn?: (() => AgentStatusIpcPayload[]) | null
  agentTransitions?: {
    subscribe: (listener: (change: AgentPaneChange) => void) => () => void
  }
  botItems?: {
    needsYouCounts: (now: number) => Promise<BotNeedsYouCounts | null>
  }
  botAccessWatch?: {
    list: () => Promise<{ ok: true; value: readonly unknown[] } | { ok: false }>
  } | null
  onClientEvent?: (
    listener: (event: { type: string }) => void,
    options?: { consumesTerminalSideEffects?: boolean }
  ) => () => void
}

export type NeedsYouBadgeCount = {
  count: number
  unverifiedWaitingPanes?: ReadonlySet<string>
  /** Milliseconds until a counted agent/item decays or a snoozed item returns. */
  nextExpiryMs?: number
}

function isOwnHostConnection(connectionId: string | null): boolean {
  if (!connectionId) {
    return true
  }
  return parseExecutionHostId(connectionId)?.kind !== 'runtime'
}

export async function countNeedsYouForBadge(
  source: NeedsYouBadgeSource,
  clock = Date.now
): Promise<NeedsYouBadgeCount> {
  const startedAt = clock()
  const [botCounts, accessResult] = await Promise.all([
    source.botItems?.needsYouCounts(startedAt),
    source.botAccessWatch?.list()
  ])
  if (botCounts === null || accessResult?.ok === false) {
    throw new Error('Needs You badge sources are temporarily unavailable')
  }
  const now = clock()

  let nextExpiryMs: number | undefined
  const trackExpiry = (ms: number) => {
    if (Number.isFinite(ms) && ms > 0) {
      nextExpiryMs = Math.min(nextExpiryMs ?? ms, ms)
    }
  }

  // Keep the newest status per pane so an older waiting row cannot outlive a newer done/working one.
  const latestByPane = new Map<string, AgentStatusIpcPayload>()
  for (const row of source.getAgentStatusSnapshotFn?.() ?? []) {
    if (row.providerSessionOnly === true || !isOwnHostConnection(row.connectionId)) {
      continue
    }
    const prev = latestByPane.get(row.paneKey)
    if (!prev || row.receivedAt >= prev.receivedAt) {
      latestByPane.set(row.paneKey, row)
    }
  }

  let agentCount = 0
  let unverifiedWaitingPanes: Set<string> | undefined
  for (const row of latestByPane.values()) {
    if (row.state !== 'waiting' && row.state !== 'blocked') {
      continue
    }
    const structuredHostOwned = row.structuredHost === 'owned' ? (true as const) : undefined
    const freshness = {
      updatedAt: row.receivedAt,
      evidenceObservedAt: row.evidenceObservedAt,
      restoredUnconfirmed: row.restoredUnconfirmed,
      structuredHostOwned
    }
    if (!isAgentStatusFresh(freshness, now, AGENT_STATUS_STALE_AFTER_MS)) {
      unverifiedWaitingPanes ??= new Set()
      unverifiedWaitingPanes.add(row.paneKey)
      continue
    }
    agentCount++
    if (!structuredHostOwned) {
      trackExpiry(
        Math.max(1, agentStatusEvidenceObservedAt(freshness) + AGENT_STATUS_STALE_AFTER_MS - now)
      )
    }
  }

  let botItemCount = 0
  if (botCounts) {
    for (const value of Object.values(botCounts.counts)) {
      if (value > 0) {
        botItemCount += value
      }
    }
    if (botCounts.staleInMs !== undefined) {
      trackExpiry(Math.max(1, botCounts.staleInMs - (now - startedAt)))
    }
  }

  const accessCount = accessResult?.ok ? accessResult.value.length : 0

  return {
    count: agentCount + botItemCount + accessCount,
    ...(unverifiedWaitingPanes ? { unverifiedWaitingPanes } : {}),
    ...(nextExpiryMs !== undefined ? { nextExpiryMs } : {})
  }
}

export function subscribeNeedsYouBadgeChanges(
  source: NeedsYouBadgeSource,
  onChange: () => void,
  isUnverifiedWaitingPane: (paneKey: string) => boolean
): () => void {
  const unsubTransitions = source.agentTransitions?.subscribe((change) => {
    if (
      change.kind !== 'observed' ||
      (change.phase === 'needs-you' && isUnverifiedWaitingPane(change.paneKey))
    ) {
      onChange()
    }
  })
  const unsubClientEvents = source.onClientEvent?.(
    (event) => {
      if (event.type === 'botsChanged') {
        onChange()
      }
    },
    { consumesTerminalSideEffects: false }
  )
  return () => {
    unsubTransitions?.()
    unsubClientEvents?.()
  }
}
