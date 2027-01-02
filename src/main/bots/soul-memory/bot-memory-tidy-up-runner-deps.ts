// What a Tidy-up runner needs from its host: the bots, their chats and memory, the run's session,
// and, for a pilot bot's status move, salvage's record and the owner's names.
import type { Bot } from '#shared/bot-types'
import type { BotTidyUpNote } from '#shared/bots/soul-memory/bot-tidy-up'
import type { BotAutomationSessions } from '../../automations/bot-automation-launch'
import type { BackgroundRunPower, BackgroundRunStop } from '../automations/bot-background-run'
import type { BotLookAroundStore } from '../look-around/bot-look-around-store'
import type { BotMemoryRecord } from './bot-memory-record'
import type { BotSalvageStore } from './bot-memory-salvage-store'
import type { TidyUpChat, TidyUpMemoryFile } from './bot-memory-tidy-up'
import type { TidyUpFiles } from './bot-memory-ops-pilot'
import type { BotTurnWatch } from '../runs/bot-run-turn-watch'
import type { UnsettledBotSessions } from '../chats/bot-unsettled-sessions'
import type { LookUsageLimit } from '../automations/bot-background-run-history'

export type BotTidyUpRunnerDeps = {
  /** Those it may start something in. */
  bots: () => readonly Bot[]
  /** Also those that are being moved, whose runs a restart cut off all the same. */
  allBots: () => readonly Bot[]
  store: Pick<BotLookAroundStore, 'get' | 'update'>
  /** The bot's chats with lines from its owner since `since`, newest first and only as many as the
   *  prompt reads; never its looks or tidy-ups. */
  newChats: (bot: Bot, since: number) => Promise<TidyUpChat[]>
  /** Cuts expired chat-attachment store paths in the formatted prompt down to their file names. */
  stripExpiredAttachments?: (text: string) => Promise<string>
  /** Whether any of the bot's conversations is running a turn. */
  busy: (bot: Bot) => boolean
  memory: Pick<BotMemoryRecord, 'change' | 'history'>
  fs: TidyUpFiles
  /** The owner's names, for reading which lines are the owner deciding (pilot bots only). */
  ownerNames?: () => Promise<string[]>
  /** Where the status move's lines are noted for salvage. */
  salvage?: Pick<BotSalvageStore, 'recordMoved'>
  /** The files in the bot's memory/ folder, the archive among them, as far as the prompt reads. */
  memoryFiles: (folder: string) => Promise<TidyUpMemoryFile[]>
  /** The text of the bot's own skills, never one a link reaches. */
  ownSkills: (folder: string) => Promise<string>
  homeFolder: (bot: Bot) => string
  sessions: Pick<BotAutomationSessions, 'startConversation' | 'release'>
  watchTurns: () => Promise<BotTurnWatch>
  stopTurn: BackgroundRunStop
  turnRunning: (sessionId: string) => boolean
  /** The usage limit that ended the Tidy-up turn, or null when none did. */
  usageLimitOf: (sessionId: string) => Promise<LookUsageLimit | null>
  /** The selected saved account, which lifts a limit hit by another account. */
  selectedAccount?: (agent: string) => string | undefined
  /** A line in the bot's Home Chat: this tidy-up changed something. */
  noteTidied: (bot: Bot, note: BotTidyUpNote) => void
  /** Turns the bot's Tidy-up off after too many failed runs in a row, saying why.
   *  `stillNeeded` rechecks inside the bot update queue so a later owner edit wins. */
  turnOff: (bot: Bot, lastError: string, stillNeeded: (bot: Bot) => boolean) => Promise<void>
  power: BackgroundRunPower
  /** The bot's Tidy now began waiting for a slot, or its run ended, so its view reads again. */
  changed?: (botId: string) => void
  now: () => number
  unsettled?: UnsettledBotSessions
}
