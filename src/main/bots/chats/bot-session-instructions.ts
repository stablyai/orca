// A bot session's launch instructions, recorded in its turn context as what its agent was given.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type {
  StructuredAgentInstructionsPolicy,
  StructuredAgentInstructionsReplacedAfterOpen
} from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { Bot } from '../../../shared/bot-types'
import {
  botConnectedChatApps,
  type BotChatAppLinks,
  type ChatAppSource
} from '../../../shared/connectors/chat-app-registry'
import type { BotSessionPlace } from '../turns/bot-orca-cli-command'
import { botSessionPreamble, type BotRulesOwner } from '../turns/bot-preamble'
import { type BotHomeFilesystem, localBotHomeFilesystem } from '../workspaces/bot-home'
import type { BotTurnContext } from '../turns/bot-turn-context'
import { botRulesCopiesFolder, createBotRulesCopies } from '../turns/bot-rules-copies'
import type { BotProjectRuntimeEnvStore } from '../workspaces/bot-project-runtime-env'
import {
  appendBotBoundProjectInstructions,
  buildBotBoundProjectInstructions
} from '../workspaces/bot-project-session-context'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { isStructuredWorkerSession } from '../../runtime/orchestration/addressing/orchestration-party'
import type { SessionPartyReader } from '../../runtime/orchestration/addressing/session-party-reader'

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
  location: Pick<AgentSessionRecord['location'], 'workspaceId'> & BotSessionPlace
  /** Empty until the provider has a conversation to resume. */
  providerHandleChain: readonly unknown[]
  /** See `StructuredAgentDefinition.instructionsEachStart`. */
  instructionsEachStart: boolean
  /** See `StructuredAgentDefinition.instructionsReplacedAfterOpen`. */
  instructionsReplacedAfterOpen?: StructuredAgentInstructionsReplacedAfterOpen
  /** Connected iMessage bot id on this host, if paired. */
  imessageBotId?: string | null
  /** Whether Orca Cloud lists Teams for this host's account. */
  cloudHasTeams?: boolean
}

/** Whether the agent needs no linked-skills update: its prompt had `section`, or none was ever linked. */
function linkedSkillsDelivered(
  record: BotSessionLaunch,
  neverLinked: boolean,
  section: string | null
): boolean {
  return startsFresh(record) || (neverLinked && section === null)
}

/** A failed lookup proves no worker, so that session still launches as a bot chat. */
export function isWorkerSession(
  sessionId: string,
  orchestrationDb?: () => SessionPartyReader | null
): boolean {
  try {
    return isOrcaSessionId(sessionId) && isStructuredWorkerSession(sessionId, orchestrationDb?.())
  } catch (error) {
    console.warn('[bots] worker lookup failed; launching as a bot chat', sessionId, error)
    return false
  }
}

/** A session's instructions by role: a worker in a bot's home gets only its linked skills and Bound
 *  Project; a bot chat gets the preamble too, bound to its turn context and live iMessage pairing. */
export function createBotSessionInstructionsResolver(
  context: Pick<BotTurnContext, 'launched' | 'workerLaunched' | 'linkedSkillsLaunched'>,
  deps: {
    store: () => BotProjectRuntimeEnvStore
    imessageBotId?: () => string | null
    cloudHasTeams?: () => boolean
    orchestrationDb?: () => SessionPartyReader | null
  }
) {
  return async (
    bot:
      | (Pick<Bot, 'id' | 'name' | 'agent' | 'folderWorkspaceId'> &
          Partial<Pick<Bot, 'skillProjects' | 'projectId'>> &
          BotRulesOwner)
      | null,
    record: Omit<
      BotSessionLaunch,
      'instructionsEachStart' | 'instructionsReplacedAfterOpen' | 'imessageBotId' | 'cloudHasTeams'
    >,
    launchDirectory: string,
    linkedSkills: string | null = null,
    policy: StructuredAgentInstructionsPolicy = { instructionsEachStart: false }
  ): Promise<string | null> => {
    if (bot && isWorkerSession(record.sessionId, deps.orchestrationDb)) {
      context.workerLaunched(
        record.sessionId,
        bot.id,
        linkedSkills,
        linkedSkillsDelivered(
          { ...record, ...policy },
          bot.skillProjects === undefined,
          linkedSkills
        )
      )
      return linkedSkills
        ? appendBotBoundProjectInstructions(linkedSkills, bot, deps.store())
        : buildBotBoundProjectInstructions(bot, deps.store())
    }
    const instructions = await botSessionInstructions(
      context,
      bot ? [bot] : [],
      {
        ...record,
        ...policy,
        imessageBotId: deps.imessageBotId?.() ?? null,
        cloudHasTeams: deps.cloudHasTeams?.()
      },
      launchDirectory,
      linkedSkills
    )
    return appendBotBoundProjectInstructions(instructions, bot, deps.store())
  }
}

/** Resolves a bot's live connected chat apps for turn-level rules updates. */
export function botTurnChatApps(
  botById: (botId: string) => BotChatAppLinks | undefined,
  {
    imessageBotId,
    cloudHasTeams
  }: { imessageBotId?: () => string | null; cloudHasTeams?: () => boolean }
): (botId: string) => readonly ChatAppSource[] | null {
  return (botId) => {
    const bot = botById(botId)
    return bot
      ? botConnectedChatApps(bot, {
          imessageBotId: imessageBotId?.() ?? null,
          cloudHasTeams: cloudHasTeams?.()
        })
      : null
  }
}

/** What the turn context words a rules update from: each bot's live connected chat apps, and the
 *  copies of the rules text chats were given, so an update can send only what changed. */
export function botTurnRulesSources(
  botById: (botId: string) => BotChatAppLinks | undefined,
  deps: { imessageBotId?: () => string | null; cloudHasTeams?: () => boolean }
) {
  return [
    botTurnChatApps(botById, deps),
    createBotRulesCopies(localBotHomeFilesystem, botRulesCopiesFolder())
  ] as const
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
      imessageBotId: record.imessageBotId,
      cloudHasTeams: record.cloudHasTeams,
      location: record.location
    },
    fs,
    (bot, files, agent, block, cliCommand) => {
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
          cliCommand,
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
    linkedSkillsDelivered(record, neverLinked, linkedSkills)
  )
  return linkedSkills ? `${preamble}\n\n${linkedSkills}` : preamble
}
