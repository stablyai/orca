// Counts items on this host that need the owner for the mobile app icon badge.
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { BotNeedsYouCounts } from '../../../shared/bots/core/bot-change-scope'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { AgentPaneChange } from '../../agent-hooks/observations/agent-transition-detector'
import {
  classifyBotsChangedBadgeEvent,
  readBotInputsState,
  summarizeBotNeedsYouCounts,
  type BotBadgeSource,
  type BotInputsState,
  type CachedBotSubtotal
} from './bot-badge-inputs'
import {
  latestOwnHostAgentRow,
  WaitingPanesTracker,
  type HostListRowPredicate
} from './waiting-panes-tracker'
import { isHostListAgentPane } from '../terminal/records/pty-audience'

export { summarizeBotNeedsYouCounts, type CachedBotSubtotal } from './bot-badge-inputs'
export { WaitingPanesTracker } from './waiting-panes-tracker'

export type NeedsYouBadgeSource = BotBadgeSource & {
  getAgentStatusSnapshotFn?: (() => AgentStatusIpcPayload[]) | null
  getAgentStatusRowsForPane?: (paneKey: string) => AgentStatusIpcPayload[]
  agentTransitions?: {
    subscribeHostLists: (listener: (change: AgentPaneChange) => void) => () => void
    subscribeFreshness?: (listener: (paneKey: string) => void) => () => void
    latestRow?: (paneKey: string) => AgentStatusIpcPayload | null
    isHostListRow?: (row: AgentStatusIpcPayload) => boolean
  }
  onBotsWritten?: (listener: () => void) => () => void
  botItems?: {
    needsYouCounts: (now: number) => Promise<BotNeedsYouCounts | null>
  }
  botAccessWatch?: {
    cachedPendingCount: () => number
  } | null
  onClientEvent?: (
    listener: (event: RuntimeClientEvent) => void,
    options?: { consumesTerminalSideEffects?: boolean }
  ) => () => void
}

export type NeedsYouBadgeCount = {
  count: number
  botSubtotal?: CachedBotSubtotal
  /** Milliseconds until a counted agent/item decays or a snoozed item returns. */
  nextExpiryMs?: number
}

function zeroBotSubtotal(
  at: number,
  botsEnabled: boolean,
  botsSignature: string | null
): CachedBotSubtotal {
  return { total: 0, at, staleAt: null, botsEnabled, botsSignature }
}

function hostListRowPredicate(source: NeedsYouBadgeSource): HostListRowPredicate {
  return source.agentTransitions?.isHostListRow
    ? (row) => source.agentTransitions!.isHostListRow!(row)
    : (row) => isHostListAgentPane(row.paneKey, row.worktreeId)
}

function readPaneRow(
  source: NeedsYouBadgeSource,
  paneKey: string,
  isHostList: HostListRowPredicate
): AgentStatusIpcPayload | null | undefined {
  if (source.getAgentStatusRowsForPane) {
    return latestOwnHostAgentRow(source.getAgentStatusRowsForPane(paneKey), isHostList)
  }
  if (source.agentTransitions?.latestRow) {
    const row = source.agentTransitions.latestRow(paneKey)
    return row && isHostList(row) ? row : null
  }
  return undefined
}

export async function countNeedsYouForBadge(
  source: NeedsYouBadgeSource,
  clock = Date.now,
  options?: {
    cachedBotSubtotal?: CachedBotSubtotal
    waitingPanes?: WaitingPanesTracker
  }
): Promise<NeedsYouBadgeCount> {
  const startedAt = clock()
  const botsEnabled = source.bots?.enabled?.() !== false
  const cached = options?.cachedBotSubtotal
  let botSubtotal: CachedBotSubtotal | undefined
  let includeBots: boolean
  if (!botsEnabled) {
    includeBots = false
    botSubtotal = zeroBotSubtotal(startedAt, false, '')
  } else if (
    cached &&
    cached.botsEnabled !== false &&
    (cached.staleAt === null || cached.staleAt > startedAt)
  ) {
    includeBots = cached.botsSignature !== ''
    botSubtotal = cached
  } else {
    const botState = readBotInputsState(source)
    includeBots = botState.includeBots
    if (!includeBots) {
      botSubtotal = zeroBotSubtotal(startedAt, true, botState.botsSignature)
    } else if (source.botItems) {
      const fresh = await source.botItems.needsYouCounts(startedAt)
      if (fresh === null) {
        throw new Error('Needs You badge sources are temporarily unavailable')
      }
      botSubtotal = summarizeBotNeedsYouCounts(fresh, botState)
    } else if (source.bots) {
      botSubtotal = zeroBotSubtotal(startedAt, true, botState.botsSignature)
    }
  }
  const now = clock()

  const tracker = options?.waitingPanes ?? new WaitingPanesTracker()
  const isHostList = hostListRowPredicate(source)
  const readPane = (paneKey: string) => readPaneRow(source, paneKey, isHostList)
  if (!tracker.isSeeded()) {
    tracker.seed(source.getAgentStatusSnapshotFn?.() ?? [], now, isHostList)
  }
  const agents = tracker.reconcile(now, readPane, isHostList)

  let nextExpiryMs = agents.nextExpiryMs
  if (botSubtotal && botSubtotal.staleAt !== null) {
    const remaining = Math.max(1, botSubtotal.staleAt - now)
    if (Number.isFinite(remaining) && remaining > 0) {
      nextExpiryMs = Math.min(nextExpiryMs ?? remaining, remaining)
    }
  }

  const accessCount = includeBots ? (source.botAccessWatch?.cachedPendingCount() ?? 0) : 0

  return {
    count: agents.count + (botSubtotal?.total ?? 0) + accessCount,
    ...(botSubtotal ? { botSubtotal } : {}),
    ...(nextExpiryMs !== undefined ? { nextExpiryMs } : {})
  }
}

export type NeedsYouBadgeSubscriptionHandlers = {
  isActive: () => boolean
  onChange: () => void
  getCachedBotSubtotal?: () => CachedBotSubtotal | undefined
  onBotSubtotalSnapshot?: (subtotal: CachedBotSubtotal) => void
  onBotSubtotalInvalidated?: () => void
  waitingPanes: WaitingPanesTracker
  clock?: () => number
}

export function subscribeNeedsYouBadgeChanges(
  source: NeedsYouBadgeSource,
  handlers: NeedsYouBadgeSubscriptionHandlers
): () => void {
  const clock = handlers.clock ?? Date.now
  const isHostList = hostListRowPredicate(source)
  const updatePane = (paneKey: string): void => {
    const row = readPaneRow(source, paneKey, isHostList)
    if (row === undefined) {
      handlers.waitingPanes.reset()
      handlers.onChange()
      return
    }
    if (handlers.waitingPanes.syncPane(paneKey, row, clock(), isHostList)) {
      handlers.onChange()
    }
  }

  const unsubTransitions = source.agentTransitions?.subscribeHostLists((change) => {
    if (!handlers.isActive()) {
      return
    }
    const touchesNeedsYou =
      change.kind === 'moved'
        ? change.from === 'needs-you' || change.to === 'needs-you'
        : change.phase === 'needs-you'
    if (!handlers.waitingPanes.isSeeded()) {
      if (touchesNeedsYou) {
        handlers.onChange()
      }
      return
    }
    // Reconcile untracked needs-you observations too: a permission title can precede the first waiting hook.
    if (handlers.waitingPanes.hasPane(change.paneKey) || touchesNeedsYou) {
      updatePane(change.paneKey)
    }
  })

  // Only revive expired/unverified waiters on freshness-only hooks; fresh waiters re-check once at expiry.
  const unsubFreshness = source.agentTransitions?.subscribeFreshness?.((paneKey) => {
    if (!handlers.isActive()) {
      return
    }
    if (handlers.waitingPanes.isSeeded() && handlers.waitingPanes.isUnverifiedPane(paneKey)) {
      updatePane(paneKey)
    }
  })

  let lastBotState: BotInputsState | null = null
  const botMetadataChanged = (): boolean => {
    const next = readBotInputsState(source)
    const cached = handlers.getCachedBotSubtotal?.()
    const prev = cached ?? lastBotState
    lastBotState = next
    return !(
      prev !== null &&
      prev.botsEnabled === next.botsEnabled &&
      next.botsSignature !== null &&
      prev.botsSignature === next.botsSignature
    )
  }

  // Deleting the final bot drops botsChanged when hasBots() turns false, so watch bot writes directly.
  const unsubBotsWritten = source.onBotsWritten?.(() => {
    if (!handlers.isActive() || !botMetadataChanged()) {
      return
    }
    handlers.onBotSubtotalInvalidated?.()
    handlers.onChange()
  })

  const unsubClientEvents = source.onClientEvent?.(
    (event) => {
      if (!handlers.isActive()) {
        return
      }
      if (event.type === 'settingsChanged') {
        if (!event.keys.includes('botsEnabled')) {
          return
        }
        const nextEnabled = source.bots?.enabled?.() !== false
        const prevEnabled =
          handlers.getCachedBotSubtotal?.()?.botsEnabled ?? lastBotState?.botsEnabled
        if (prevEnabled === undefined || nextEnabled !== prevEnabled) {
          if (lastBotState) {
            lastBotState = { ...lastBotState, botsEnabled: nextEnabled }
          }
          handlers.onBotSubtotalInvalidated?.()
          handlers.onChange()
        }
        return
      }
      if (event.type !== 'botsChanged') {
        return
      }
      if (source.bots?.enabled?.() === false) {
        const prevEnabled =
          handlers.getCachedBotSubtotal?.()?.botsEnabled ?? lastBotState?.botsEnabled
        if (prevEnabled !== false) {
          lastBotState = { botsEnabled: false, botsSignature: '', includeBots: false }
          handlers.onBotSubtotalInvalidated?.()
          handlers.onChange()
        }
        return
      }
      const parsed = classifyBotsChangedBadgeEvent(event)
      if (
        !parsed.hasSubtotal &&
        !parsed.needsInvalidation &&
        !parsed.checkBotMetadata &&
        !parsed.notifyAccess
      ) {
        return
      }
      let changed = parsed.notifyAccess
      if (event.needsYou) {
        const cached = handlers.getCachedBotSubtotal?.()
        const reuseCachedState =
          cached?.botsEnabled === true && event.kinds !== undefined && !event.kinds.includes('bot')
        const state = reuseCachedState
          ? {
              botsEnabled: true,
              botsSignature: cached.botsSignature ?? null,
              includeBots: cached.botsSignature !== ''
            }
          : readBotInputsState(source)
        lastBotState = state
        handlers.onBotSubtotalSnapshot?.(summarizeBotNeedsYouCounts(event.needsYou, state))
        changed = true
      } else if (parsed.needsInvalidation || (parsed.checkBotMetadata && botMetadataChanged())) {
        handlers.onBotSubtotalInvalidated?.()
        changed = true
      }
      if (changed) {
        handlers.onChange()
      }
    },
    { consumesTerminalSideEffects: false }
  )

  return () => {
    unsubTransitions?.()
    unsubFreshness?.()
    unsubBotsWritten?.()
    unsubClientEvents?.()
  }
}
