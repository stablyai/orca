// The notes a bot chat's turn carries beside its files, and the throttled digest on stale In-progress items.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_MS } from '#shared/bots/settings/bot-system-wake-policy'
import {
  type BotIdleDigestState,
  encodeIdleDigestState,
  filterEligibleIdleItems,
  formatIdleItemsDigest,
  isIdleDigestThrottled,
  parseIdleDigestState
} from './bot-idle-items-digest'
import type { ReadStoppedItem } from './bot-stopped-item'

const IDLE_MEMO_MAX = 500

/** A note for a turn, and what to record once the turn has it. */
export type BotTurnNote = {
  text: string
  idleKey?: string
  turns?: string
  given: () => void
  /** The turn it was given to never ran; returns the `idleKey` that leaves, if it had one. */
  unsay?: () => string | undefined
}

/** A chat's notes for the turn starting now; `message` the person's message that opens it, if any. */
export type BotTurnNoteRead = (
  sessionId: string,
  botId: string,
  message?: Pick<
    AgentJournalMessageItem,
    'typedBy' | 'automationRun' | 'memorySource' | 'from' | 'command'
  >,
  clientMessageId?: string,
  recorded?: { idleItems?: string | null; personTurns?: string | null }
) => Promise<BotTurnNote | null>

/** `given`, recording `note` as had too. */
export function withNoteGiven<A extends unknown[]>(
  note: BotTurnNote | null,
  given: (...args: A) => void
): (...args: A) => void {
  return (...args) => {
    note?.given()
    given(...args)
  }
}

export type BotIdleItemsNoteOptions = {
  now?: number
  /** Cooldown window between digests in ms; `null` disables stale-item nudges. */
  cooldownMs?: number | null
  cliCommand?: string
}

/** Throttled digest of this chat's stale In-progress items with nothing behind them: at most one
 *  combined digest per chat per cooldown window, persisted in `idleItems` across restarts. */
export async function botIdleItemsNote(
  memo: Map<string, BotIdleDigestState>,
  sessionId: string,
  recordedIdle: string | null | undefined,
  read: ReadStoppedItem,
  options?: BotIdleItemsNoteOptions
): Promise<BotTurnNote | null> {
  const now = options?.now ?? Date.now()
  const cooldownMs =
    options?.cooldownMs === undefined ? BOT_SYSTEM_WAKE_THROTTLE_DEFAULT_MS : options.cooldownMs
  const remember = (state: BotIdleDigestState): void => {
    memo.delete(sessionId)
    memo.set(sessionId, state)
    if (memo.size > IDLE_MEMO_MAX) {
      memo.delete(memo.keys().next().value ?? '')
    }
  }
  const before = memo.get(sessionId) ?? parseIdleDigestState(recordedIdle)
  if (isIdleDigestThrottled(before, now, cooldownMs)) {
    remember(before)
    return null
  }
  const { items } = await read([])
  const eligible = filterEligibleIdleItems(items, now, cooldownMs ?? 0)
  remember(before)
  if (eligible.length === 0) {
    return null
  }
  const nextState: BotIdleDigestState = { lastNudgedAt: now }
  return {
    text: formatIdleItemsDigest(eligible, options?.cliCommand),
    idleKey: encodeIdleDigestState(nextState),
    given: () => remember(nextState),
    unsay: () => {
      remember(before)
      return encodeIdleDigestState(before)
    }
  }
}
