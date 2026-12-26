// Tidy-up: once a night, a bot tidies its own memory from its new chats. Its run has no tools and
// replies with a draft (see bot-memory-tidy-up-draft.ts), which Orca checks and writes itself.
import { createHash } from 'node:crypto'
import { botFailure, botFailureEnglishTable } from '../../../shared/bots/core/bot-failure-copy'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { BOT_MEMORY_INDEX_LINE_CAP } from '../../../shared/bot-memory-lines'
import {
  TIDY_UP_DEFAULT_AT,
  TIDY_UP_WINDOW_MS,
  botTidyUp,
  tidyUpSlot,
  type TidyNowRefusal,
  type BotTidyUpSummary,
  type TidyUpEvery,
  tidyUpChangeCount
} from '../../../shared/bots/soul-memory/bot-tidy-up'
import type { BotMemoryHistoryRow } from '../../../shared/bots/soul-memory/bot-memory-history'
import { tidyUpSupported, type Bot } from '../../../shared/bot-types'
import { lookAroundSupported } from '../../../shared/bots/look-around/bot-look-around'
import { journalRowReplyText } from '../../../shared/agent-session/view/messages/antigravity-invented-user-turn'
import { nativeChatProseToMarkdown } from '../../../shared/native-chat/transcript/row-content/native-chat-prose'
import type { NativeChatTurnJournal } from '../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import { BOT_MEMORY_ARCHIVE_TOPIC } from '../../../shared/bots/soul-memory/bot-memory-archive'
import {
  completedScheduledRunSince,
  slotTaken,
  withBackgroundRun,
  type BackgroundRuns,
  type LookAroundRun
} from '../automations/bot-background-run-history'
import { isUntaggedUserMessage, ownerOnlyTurns } from '../turns/bot-turn-rows'
import {
  memoryFilesText,
  TIDY_UP_CHATS,
  TIDY_UP_INDEX_BLOCK,
  TIDY_UP_MAX_FILED,
  TIDY_UP_MEMORY_FILES,
  TIDY_UP_PROMPT_OPENING,
  TIDY_UP_REPLACED_BLOCK,
  TIDY_UP_TARGET_FACTS,
  tidyUpPrompt,
  type TidyUpChat,
  type TidyUpMemoryFile
} from './bot-memory-tidy-up-prompt'

/** A tidy-up still going after this long awake is stopped and recorded as failed. */
export const TIDY_UP_RUN_LIMIT_MS = 10 * 60 * 1000
/** Each bot's nightly start lands at its own fixed point this far into the night's hours, so bots
 *  don't all start in the same second. */
export const TIDY_UP_START_SPREAD_MS = 60 * 60 * 1000
/** New facts a tidy-up may add beyond the ones it merged away. */
export const TIDY_UP_MAX_NEW_FACTS = 6
/** Its chats are read back this far the first time. */
export const TIDY_UP_FIRST_LOOKBACK_MS = 24 * 60 * 60 * 1000
export const TIDY_UP_ARCHIVE = BOT_MEMORY_ARCHIVE_TOPIC
const MAX_RUNS = 30
const DAY_MS = 24 * 60 * 60 * 1000

export const TIDY_UP_FAILURE_CODES = {
  unfinished: botFailure('tidyUpUnfinished'),
  timedOut: botFailure('tidyUpTimedOut', { minutes: TIDY_UP_RUN_LIMIT_MS / 60_000 }),
  couldNotStart: botFailure('tidyUpCouldNotStart'),
  asleep: botFailure('tidyUpAsleep'),
  unreadChats: botFailure('tidyUpUnreadChats'),
  noDraft: botFailure('tidyUpNoDraft'),
  noOps: botFailure('tidyUpNoOps'),
  notListLines: botFailure('tidyUpNotListLines'),
  badTopic: botFailure('tidyUpBadTopic'),
  tooLong: botFailure('tidyUpTooLong', { max: BOT_MEMORY_INDEX_LINE_CAP }),
  tooManyRemoved: botFailure('tidyUpTooManyRemoved'),
  tooManyAdded: botFailure('tidyUpTooManyAdded'),
  notCopied: botFailure('tidyUpNotCopied'),
  tooManyFiled: botFailure('tidyUpTooManyFiled', { max: TIDY_UP_MAX_FILED }),
  changed: botFailure('tidyUpChanged'),
  notApplied: botFailure('tidyUpNotApplied')
}

export const TIDY_UP_FAILURES = botFailureEnglishTable(TIDY_UP_FAILURE_CODES)

export {
  memoryFilesText,
  TIDY_UP_CHATS,
  TIDY_UP_INDEX_BLOCK,
  TIDY_UP_MAX_FILED,
  TIDY_UP_MEMORY_FILES,
  TIDY_UP_PROMPT_OPENING,
  TIDY_UP_REPLACED_BLOCK,
  TIDY_UP_TARGET_FACTS,
  tidyUpPrompt,
  type TidyUpChat,
  type TidyUpMemoryFile
}

/** A bot's nightly Tidy-up runs, kept beside its looks. */
export type BotTidyUpState = BackgroundRuns & {
  /** Its chats are read from here on: when the last tidy-up that applied started. */
  through?: number
  /** Before any tidy-up applied: where the first one that failed read its chats from. */
  firstFrom?: number
  /** When it last found nothing new to tidy, so it waits for the next night. */
  checkedAt?: number
  /** The last tidy-up that changed something, for its summary. */
  last?: BotTidyUpSummary
  /** When this host first offered it to a bot made before its agent could tidy (see
   *  `tidyUpOfferedNow`); no night before it is caught up. */
  offeredAt?: number
}

const EMPTY: BotTidyUpState = { runs: [] }

export function tidyUpState(state: { tidyUp?: BotTidyUpState }): BotTidyUpState {
  return state.tidyUp ?? EMPTY
}

/** Due from the night's start until the next one, unless this night already ran or found nothing
 *  new; once a week, also unless one applied in the six nights before. A host asleep through the
 *  night's hours catches up on its first awake tick, for a night Tidy-up was on for; a run its
 *  sleep cut short is tried again. */
function tidyUpDue(
  state: BotTidyUpState,
  now: number,
  every: TidyUpEvery = 'night',
  /** When Tidy-up was last turned on (the setting's `since`, else when the bot was made). */
  onSince = 0,
  /** Past the night's start, when this bot's run begins (`tidyUpStartOffset`). */
  offsetMs = 0,
  at: string = TIDY_UP_DEFAULT_AT
): boolean {
  const from = tidyUpSlot(now, at)
  const inWindow = now < from + TIDY_UP_WINDOW_MS
  if (
    (inWindow && now < from + offsetMs) ||
    slotTaken(state.runs, from, now) ||
    (state.checkedAt ?? 0) >= from ||
    (!inWindow && onSince > from)
  ) {
    return false
  }
  return every === 'night' || (state.through ?? 0) < from - 6 * DAY_MS
}

/** The bot's fixed start within the night, from its id: the same every night and on every host. */
export function tidyUpStartOffset(botId: string): number {
  return createHash('sha256').update(botId).digest().readUInt32BE(0) % TIDY_UP_START_SPREAD_MS
}

/** The bot's scheduled tidy-up is due: on, and owed a night it was on for. */
export function tidyUpOwed(
  bot: Pick<Bot, 'id' | 'tidyUp' | 'createdAt'>,
  state: BotTidyUpState,
  now: number
): boolean {
  const { on, at, since, every, atSince = 0 } = botTidyUp(bot)
  const from = tidyUpSlot(now, at)
  if (!on || (state.offeredAt ?? 0) > from) {
    return false
  }
  const dayStart = new Date(from).setHours(0, 0, 0, 0)
  const ranToday =
    atSince >= from
      ? slotTaken(state.runs, dayStart, now) || (state.checkedAt ?? 0) >= dayStart
      : atSince >= dayStart && completedScheduledRunSince(state.runs, dayStart)
  if (ranToday) {
    return false
  }
  const onSince = Math.max(since ?? bot.createdAt, state.offeredAt ?? 0)
  return tidyUpDue(state, now, every, onSince, tidyUpStartOffset(bot.id), at)
}

/** Until every agent could tidy, only Look around's agents could; a bot on another agent that never
 *  set Tidy-up is offered it now, so its first run waits for the next night instead of catching up
 *  at once. Null when it needs no stamp. */
export function tidyUpOfferedNow(
  bot: Pick<Bot, 'agent' | 'tidyUp'>,
  state: BotTidyUpState,
  now: number
): BotTidyUpState | null {
  const offered =
    lookAroundSupported(bot.agent) || bot.tidyUp !== undefined || state.offeredAt !== undefined
  return offered || state.runs.length > 0 ? null : { ...state, offeredAt: now }
}

export type TidyUpApplied = Pick<
  BotTidyUpSummary,
  'learned' | 'replaced' | 'filed' | 'moved' | 'merged' | 'skipped'
>

/** A run that changed something, as its summary shows it, with the History row it wrote; null
 *  when it changed nothing. */
export function tidyUpRunSummary(
  history: readonly Pick<BotMemoryHistoryRow, 'id' | 'at' | 'by'>[],
  applied: TidyUpApplied,
  run: { startedAt: number; chats: number; now: number }
): BotTidyUpSummary | null {
  const { startedAt, chats, now } = run
  const row = history.find((entry) => entry.by.kind === 'tidy-up' && entry.at >= startedAt)
  const summary = { at: now, tookMs: now - startedAt, chats, rowId: row?.id ?? null, ...applied }
  return tidyUpChangeCount(summary) > 0 ? summary : null
}

/** Why Tidy now won't start a run; null when it will. */
export function tidyNowRefusal(
  bot: Pick<Bot, 'agent' | 'paused'> | undefined,
  at: { running: boolean; busy: boolean }
): TidyNowRefusal | null {
  if (!bot) {
    return 'not_found'
  }
  if (!tidyUpSupported(bot.agent)) {
    return 'unsupported'
  }
  if (bot.paused) {
    return 'paused'
  }
  if (at.running) {
    return 'running'
  }
  if (at.busy) {
    return 'busy'
  }
  return null
}

export function beginTidyUp(
  state: BotTidyUpState,
  sessionId: string,
  now: number,
  scheduled: Pick<Bot, 'tidyUp'> | null
): BotTidyUpState {
  const slot = scheduled ? { scheduledAt: tidyUpSlot(now, botTidyUp(scheduled).at) } : {}
  return withBackgroundRun(state, sessionId, now, MAX_RUNS, slot)
}

/** A tidy-up that applied moves the chats it read behind it. */
export function endTidyUp(
  state: BotTidyUpState,
  sessionId: string,
  now: number,
  outcome: { error: string; alerted: boolean; asleep?: boolean } | { through: number }
): BotTidyUpState {
  const failure: Partial<LookAroundRun> =
    'error' in outcome
      ? {
          error: outcome.error,
          ...(outcome.alerted ? { alerted: true as const } : {}),
          ...(outcome.asleep ? { asleep: true as const } : {})
        }
      : {}
  return {
    ...state,
    runs: state.runs.map((run) =>
      run.sessionId === sessionId && run.endedAt === undefined
        ? { ...run, endedAt: now, ...failure }
        : run
    ),
    ...('through' in outcome ? { through: outcome.through } : {})
  }
}

/** Chats with a turn since `since`, newest first. A record also changes when no one speaks (a restart
 *  renews every lease), so its update time would pick every chat; only a record from before turn
 *  previews falls back to it. */
export function chatsSpokenInSince<T extends Pick<AgentSessionRecord, 'lastTurn' | 'updatedAt'>>(
  records: readonly T[],
  since: number
): T[] {
  const spokenAt = (record: T) => record.lastTurn?.at ?? record.updatedAt
  return records
    .filter((record) => spokenAt(record) >= since)
    .toSorted((a, b) => spokenAt(b) - spokenAt(a))
}

/**
 * The owner's own messages since `since`, and the bot's replies in turns only the owner asked: a
 * turn that also took mail, a connector or automation delivery, or one Orca can't place, gives
 * nothing of the bot's, so what an outside sender said never comes back as the bot's own words.
 */
export function ownerChatLines(
  journal: Pick<NativeChatTurnJournal, 'items' | 'submissions'>,
  since: number
): TidyUpChat['lines'] {
  const ownerTurns = ownerOnlyTurns(journal)
  return journal.items.flatMap(({ itemId, body, observedAt, turnScope }) => {
    if (body.kind !== 'message' || observedAt < since) {
      return []
    }
    const owner = isUntaggedUserMessage(body)
    const turn = turnScope?.kind === 'turn' ? turnScope.turnItemId : null
    const reply = body.role === 'assistant' && turn !== null && ownerTurns.has(turn)
    const text = journalRowReplyText(
      itemId,
      body.role,
      nativeChatProseToMarkdown(body.blocks)
    ).trim()
    return text && (owner || reply)
      ? [{ by: owner ? ('owner' as const) : ('bot' as const), text }]
      : []
  })
}
