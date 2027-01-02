import type { AgentSessionBotContextKeys } from '#shared/agent-session/lifecycle/agent-session-record'
import type {
  StructuredAgentSessionTurnContext,
  TurnEndedRows
} from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { BotTurnSharedLessons } from '../lessons/bot-turn-shared-lessons'
import type { BotHomeFiles } from './bot-preamble'
import type { BotLaunchedRules } from './bot-turn-rules-update'

export type BotTurnContext = StructuredAgentSessionTurnContext & {
  /** Any session's agent is starting, a bot's or not: what it was told once counts as unknown. */
  starting: (sessionId: string) => void
  /** The session's agent started; `delivered` when its instructions carried these files, `resumed`
   *  when it carries on its earlier conversation. */
  launched: (
    sessionId: string,
    botId: string,
    folder: string,
    files: BotHomeFiles,
    delivered: boolean,
    rules: BotLaunchedRules,
    resumed: boolean,
    recordedKeys?: AgentSessionBotContextKeys
  ) => void
  /** A worker in the bot's home started: its turns carry only linked-skills updates. */
  workerLaunched: (
    sessionId: string,
    botId: string,
    section: string | null,
    delivered: boolean
  ) => void
  /** The launch's linked-skills section; `delivered` when its instructions carried it. */
  linkedSkillsLaunched: (sessionId: string, section: string | null, delivered: boolean) => void
  /** The launch's approved shared-lessons catalog revision; `delivered` when its instructions carried it. */
  sharedLessonsLaunched?: (
    sessionId: string,
    revision: string | null,
    delivered: boolean,
    failed?: boolean
  ) => void
  /** Attaches the live approved shared-lessons reader for subsequent turns. */
  setSharedLessons?: (lessons: BotTurnSharedLessons) => void
}

export type BotFirstRun = {
  /** Whether this session's next turn is in its bot's first run there, so it carries the rules. */
  active: (botId: string, sessionId: string) => boolean
  /** A turn's reply there is final, even with its workers still running; first run ends when a
   *  real turn completes there (`realTurnCompleted`). Null when its bot isn't in first run there. */
  turnReplied: (
    botId: string,
    sessionId: string,
    turnId: string,
    readItems: (since: number | null) => Promise<TurnEndedRows>
  ) => Promise<void> | null
}

export type Held = string | null | undefined
