// A bot session's launch instructions, recorded in its turn context as what its agent was given.
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type {
  StructuredAgentInstructionsPolicy,
  StructuredAgentInstructionsReplacedAfterOpen
} from '../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { Bot } from '../../shared/bot-types'
import {
  botConnectedChatApps,
  type BotChatAppLinks,
  type ChatAppSource
} from '../../shared/connectors/chat-app-registry'
import { botSessionPreamble, type BotRulesOwner } from './bot-preamble'
import { type BotHomeFilesystem, localBotHomeFilesystem } from './bot-home'
import type { BotProjectRuntimeEnvStore } from './bot-project-runtime-env'
import { appendBotBoundProjectInstructions } from './bot-project-session-context'
import type { BotTurnContext } from './bot-turn-context'

function startsFresh(record: BotSessionLaunch): boolean {
  return record.instructionsEachStart || record.providerHandleChain.length === 0
}

/** Orca's Tools and Rules reach the context only when its prompt is built now: a fork may carry on
 *  its source's thread, so only an agent that rebuilds its prompt or switched harness counts it as given. */
function rulesDelivered(record: BotSessionLaunch): boolean {
  return (
    record.instructionsEachStart ||
    (record.providerHandleChain.length === 0 &&
      (!record.forkedFrom || record.providerSwitchedAtFence !== undefined))
  )
}

type BotSessionLaunch = Pick<
  AgentSessionRecord,
  | 'sessionId'
  | 'provider'
  | 'instructionsKey'
  | 'botContextKeys'
  | 'forkedFrom'
  | 'providerSwitchedAtFence'
> & {
  location: Pick<AgentSessionRecord['location'], 'workspaceId'>
  /** Empty until the provider has a conversation to resume. */
  providerHandleChain: readonly unknown[]
  /** See `StructuredAgentDefinition.instructionsEachStart`. */
  instructionsEachStart: boolean
  /** See `StructuredAgentDefinition.instructionsReplacedAfterOpen`. */
  instructionsReplacedAfterOpen?: StructuredAgentInstructionsReplacedAfterOpen
  /** Connected iMessage bot id on this host, if paired. */
  imessageBotId?: string | null
}

/** Binds turn context, live iMessage pairing, and optional bound project store so session launch wiring stays one call. */
export function createBotSessionInstructionsResolver(
  context: Pick<BotTurnContext, 'launched' | 'linkedSkillsLaunched'>,
  options?:
    | (() => string | null)
    | { imessageBotId?: () => string | null; store?: () => BotProjectRuntimeEnvStore }
) {
  const imessageBotId = typeof options === 'function' ? options : options?.imessageBotId
  const boundProjectStore = typeof options === 'function' ? undefined : options?.store
  return async (
    bot:
      | (Pick<Bot, 'id' | 'name' | 'agent' | 'folderWorkspaceId'> &
          Partial<Pick<Bot, 'skillProjects' | 'projectId'>> &
          BotRulesOwner)
      | null,
    record: Omit<
      BotSessionLaunch,
      'instructionsEachStart' | 'instructionsReplacedAfterOpen' | 'imessageBotId'
    >,
    launchDirectory: string,
    linkedSkills: string | null = null,
    instructions: StructuredAgentInstructionsPolicy = { instructionsEachStart: false }
  ): Promise<string | null> => {
    const base = await botSessionInstructions(
      context,
      bot ? [bot] : [],
      { ...record, ...instructions, imessageBotId: imessageBotId?.() ?? null },
      launchDirectory,
      linkedSkills
    )
    return boundProjectStore
      ? appendBotBoundProjectInstructions(base, bot, boundProjectStore())
      : base
  }
}

/** Resolves a bot's live connected chat apps for turn-level rules updates. */
export function botTurnChatApps(
  botById: (botId: string) => BotChatAppLinks | undefined,
  imessageBotId?: () => string | null
): (botId: string) => readonly ChatAppSource[] | null {
  return (botId) => {
    const bot = botById(botId)
    return bot ? botConnectedChatApps(bot, { imessageBotId: imessageBotId?.() ?? null }) : null
  }
}

/** A bot session's preamble, read from the folder it runs in, recorded as what its agent has. */
export async function botSessionInstructions(
  context: Pick<BotTurnContext, 'launched' | 'linkedSkillsLaunched'>,
  bots: readonly (BotRulesOwner &
    Pick<Bot, 'id' | 'agent' | 'folderWorkspaceId'> &
    Partial<Pick<Bot, 'skillProjects'>>)[],
  record: BotSessionLaunch,
  launchDirectory: string,
  /** How to use its linked projects' skills; a resumed agent gets it on its next turn. */
  linkedSkills: string | null = null,
  fs: Pick<BotHomeFilesystem, 'readText'> = localBotHomeFilesystem
): Promise<string | null> {
  let neverLinked = false
  const preamble = await botSessionPreamble(
    bots,
    {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      launchDirectory,
      provider: record.provider,
      imessageBotId: record.imessageBotId
    },
    fs,
    (bot, files, agent, block) => {
      // Unlinking leaves an empty list, so a bot without one never had linked skills to replace.
      neverLinked = bot.skillProjects === undefined
      context.launched(
        record.sessionId,
        bot.id,
        launchDirectory,
        files,
        startsFresh(record),
        {
          block,
          agent,
          name: bot.name,
          delivered: rulesDelivered(record),
          recorded: record.instructionsKey ?? null,
          rebuilt: record.instructionsEachStart,
          ...(record.instructionsReplacedAfterOpen
            ? { replacedAfterOpen: record.instructionsReplacedAfterOpen }
            : {})
        },
        record.providerHandleChain.length > 0,
        record.botContextKeys
      )
    }
  )
  if (preamble === null) {
    return null
  }
  context.linkedSkillsLaunched(
    record.sessionId,
    linkedSkills,
    startsFresh(record) || (neverLinked && linkedSkills === null)
  )
  return linkedSkills ? `${preamble}\n\n${linkedSkills}` : preamble
}
