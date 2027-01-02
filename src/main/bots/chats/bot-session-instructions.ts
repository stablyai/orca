// A bot session's launch instructions, recorded in its turn context as what its agent was given.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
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
import type { BotProjectRuntimeEnvStore } from '../workspaces/bot-project-runtime-env'
import {
  appendBotBoundProjectInstructions,
  buildBotBoundProjectInstructions
} from '../workspaces/bot-project-session-context'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import type { BotSharedLessonCatalogEntry } from '#shared/bots/lessons/bot-shared-lesson'
import {
  botSharedLessonsCatalogRevision,
  formatBotSharedLessonsCatalog
} from '#shared/bots/lessons/bot-shared-lesson-catalog'
import {
  type BotTurnSharedLessons,
  NO_BOT_TURN_SHARED_LESSONS
} from '../lessons/bot-turn-shared-lessons'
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
  context: Pick<
    BotTurnContext,
    'launched' | 'workerLaunched' | 'linkedSkillsLaunched' | 'sharedLessonsLaunched'
  >,
  deps: {
    store: () => BotProjectRuntimeEnvStore
    imessageBotId?: () => string | null
    cloudHasTeams?: () => boolean
    orchestrationDb?: () => SessionPartyReader | null
    sharedLessons?: BotTurnSharedLessons
  }
) {
  return async (
    bot:
      | (Pick<Bot, 'id' | 'name' | 'agent' | 'folderWorkspaceId'> &
          Partial<Pick<Bot, 'skillProjects' | 'projectId'>> &
          BotRulesOwner)
      | null,
    record: Omit<BotSessionLaunch, 'instructionsEachStart' | 'imessageBotId' | 'cloudHasTeams'>,
    launchDirectory: string,
    linkedSkills: string | null = null,
    instructionsEachStart = false
  ): Promise<string | null> => {
    if (bot && isWorkerSession(record.sessionId, deps.orchestrationDb)) {
      context.workerLaunched(
        record.sessionId,
        bot.id,
        linkedSkills,
        linkedSkillsDelivered(
          { ...record, instructionsEachStart },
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
        instructionsEachStart,
        imessageBotId: deps.imessageBotId?.() ?? null,
        cloudHasTeams: deps.cloudHasTeams?.()
      },
      launchDirectory,
      linkedSkills,
      localBotHomeFilesystem,
      deps.sharedLessons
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

/** A bot session's preamble, read from the folder it runs in, recorded as what its agent has. */
export async function botSessionInstructions(
  context: Pick<BotTurnContext, 'launched' | 'linkedSkillsLaunched' | 'sharedLessonsLaunched'>,
  bots: readonly (BotRulesOwner &
    Pick<Bot, 'id' | 'agent' | 'folderWorkspaceId'> &
    Partial<Pick<Bot, 'skillProjects'>>)[],
  record: BotSessionLaunch,
  launchDirectory: string,
  /** How to use its linked projects' skills; a resumed agent gets it on its next turn. */
  linkedSkills: string | null = null,
  fs: Pick<BotHomeFilesystem, 'readText'> = localBotHomeFilesystem,
  sharedLessons: BotTurnSharedLessons = NO_BOT_TURN_SHARED_LESSONS
): Promise<string | null> {
  let neverLinked = false
  let resolvedBotId: string | null = null
  let resolvedCliCommand = 'orca'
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
      resolvedBotId = bot.id
      resolvedCliCommand = cliCommand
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
          rebuilt: record.instructionsEachStart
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
  let approvedLessons: readonly BotSharedLessonCatalogEntry[] | null = []
  if (resolvedBotId) {
    try {
      approvedLessons = await sharedLessons.listApprovedForBot(resolvedBotId)
    } catch {
      approvedLessons = null
    }
  }
  const lessonsCatalog = approvedLessons
    ? formatBotSharedLessonsCatalog(approvedLessons, resolvedCliCommand)
    : null
  const lessonsRevision = approvedLessons
    ? botSharedLessonsCatalogRevision(approvedLessons, resolvedCliCommand)
    : null
  context.sharedLessonsLaunched?.(
    record.sessionId,
    lessonsRevision,
    startsFresh(record),
    approvedLessons === null
  )
  return [preamble, linkedSkills, lessonsCatalog].filter(Boolean).join('\n\n')
}
