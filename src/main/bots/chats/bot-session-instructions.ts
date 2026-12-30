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
import {
  botHomeFolder,
  type BotHomeFilesystem,
  localBotHomeFilesystem
} from '../workspaces/bot-home'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { isProjectOwnedBot } from '../../../shared/bots/workspaces/project-bot'
import type { BotTurnContext } from '../turns/bot-turn-context'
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
  location: Pick<AgentSessionRecord['location'], 'workspaceId'> &
    Partial<Pick<AgentSessionRecord['location'], 'executionHostId'>> &
    BotSessionPlace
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
 *  Project; a bot chat (including an owner Project Bot worktree sub-session) gets the full preamble
 *  bound to its turn context and live iMessage pairing; a dispatched worker in a Project worktree
 *  gets concise read-only shared Project MEMORY.md. */
export function createBotSessionInstructionsResolver(
  context: Pick<BotTurnContext, 'launched' | 'workerLaunched' | 'linkedSkillsLaunched'>,
  deps: {
    store: () => BotProjectRuntimeEnvStore
    imessageBotId?: () => string | null
    cloudHasTeams?: () => boolean
    orchestrationDb?: () => SessionPartyReader | null
    /** Resolves a bot's managed home folder (`~/.orca/bots/<slug>`) when decoupled from session CWD. */
    botHomeDirectory?: (bot: Pick<Bot, 'folder'>) => string
    /** Read-only shared project MEMORY.md for non-bot Project worktree/folder sessions. */
    resolveWorktreeSharedMemory?: (
      record: Omit<BotSessionLaunch, 'instructionsEachStart' | 'imessageBotId' | 'cloudHasTeams'>
    ) => Promise<string | null>
  }
) {
  return async (
    bot:
      | (Pick<Bot, 'id' | 'name' | 'agent' | 'folderWorkspaceId'> &
          Partial<Pick<Bot, 'skillProjects' | 'projectId' | 'projectOwned' | 'folder'>> &
          BotRulesOwner)
      | null,
    record: Omit<BotSessionLaunch, 'instructionsEachStart' | 'imessageBotId' | 'cloudHasTeams'>,
    launchDirectory: string,
    linkedSkills: string | null = null,
    instructionsEachStart = false
  ): Promise<string | null> => {
    if (!bot) {
      const sharedMemory = await deps.resolveWorktreeSharedMemory?.(record)
      if (!sharedMemory) {
        return linkedSkills
      }
      return linkedSkills ? `${linkedSkills}\n\n${sharedMemory}` : sharedMemory
    }
    if (isWorkerSession(record.sessionId, deps.orchestrationDb)) {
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
    const isWorktreeSubsession =
      folderWorkspaceKey(bot.folderWorkspaceId) !== record.location.workspaceId
    const homeDirectory =
      (isProjectOwnedBot(bot) || isWorktreeSubsession) && bot.folder
        ? (deps.botHomeDirectory?.({ folder: bot.folder }) ?? botHomeFolder({ folder: bot.folder }))
        : undefined
    const instructions = await botSessionInstructions(
      context,
      [bot],
      {
        ...record,
        instructionsEachStart,
        imessageBotId: deps.imessageBotId?.() ?? null,
        cloudHasTeams: deps.cloudHasTeams?.()
      },
      launchDirectory,
      linkedSkills,
      localBotHomeFilesystem,
      {
        botHomeDirectory: homeDirectory,
        botId: bot.id,
        isProjectBot: isProjectOwnedBot(bot),
        isWorktreeSubsession
      }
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

/** A bot session's preamble, read from `botHomeDirectory` (or `launchDirectory`), recorded as what its agent has. */
export async function botSessionInstructions(
  context: Pick<BotTurnContext, 'launched' | 'linkedSkillsLaunched'>,
  bots: readonly (BotRulesOwner &
    Pick<Bot, 'id' | 'agent' | 'folderWorkspaceId'> &
    Partial<Pick<Bot, 'skillProjects'>>)[],
  record: BotSessionLaunch,
  launchDirectory: string,
  /** How to use its linked projects' skills; a resumed agent gets it on its next turn. */
  linkedSkills: string | null = null,
  fs: Pick<BotHomeFilesystem, 'readText'> = localBotHomeFilesystem,
  /** Managed bot home (`~/.orca/bots/<slug>`) and Project Bot session metadata when decoupled from `launchDirectory`. */
  projectBotSession?: {
    botHomeDirectory?: string
    botId?: string
    isProjectBot?: boolean
    isWorktreeSubsession?: boolean
  }
): Promise<string | null> {
  let neverLinked = false
  const botHomeDirectory = projectBotSession?.botHomeDirectory
  const homeFolder = botHomeDirectory ?? launchDirectory
  const preamble = await botSessionPreamble(
    bots,
    {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      launchDirectory,
      ...(botHomeDirectory ? { botHomeDirectory } : {}),
      ...(projectBotSession?.botId ? { botId: projectBotSession.botId } : {}),
      ...(projectBotSession?.isProjectBot ? { isProjectBot: true } : {}),
      ...(projectBotSession?.isWorktreeSubsession ? { isWorktreeSubsession: true } : {}),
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
        homeFolder,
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
  return linkedSkills ? `${preamble}\n\n${linkedSkills}` : preamble
}
