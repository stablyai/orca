// A host's structured-session wiring for bots: preambles, own tools, the turn context, and look-around turns.
import type { Bot, BotAgent } from '../../shared/bot-types'
import {
  createBotProviderSwitchWiring,
  type BotProviderSwitchSyncOptions
} from './bot-provider-switch-sync'
import { BoundedMap } from '../../shared/collections/bounded-map'
import type { KnownPairedBotRoster } from './paired-bot-rosters'
import type { StructuredAgentSessionRuntimeDeps } from '../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import { botHomeFolder, localBotHomeFilesystem } from './bot-home'
import type { botEffectiveLaunchOptions } from './bot-start-options'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import type { BotLookAroundStore } from './bot-look-around-store'
import type { BotTurnNoteRead } from './bot-active-work'
import {
  createSessionLaunchedToolsStore,
  sessionHostMcpChanges,
  sessionLaunchToolsChanged,
  sessionLaunchToolsOutdated,
  sessionMcpLaunchTools
} from '../mcp-servers/session-mcp-launch'
import { sessionHostMcpDelivered } from '../mcp-servers/session-host-mcp-delivery'
import { withBotChatKeyEnv } from '../api-keys/api-key-bot-launch'
import { createBotTurnContext } from './bot-turn-context'
import type { TurnEndedVerdict } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { BotChatJournal } from './bot-turn-rows'
import type { BotRecentChatsSection } from './bot-recent-chats'
import { botSessionAgent } from './bot-preamble'
import { botFirstRun } from './bot-first-run'
import { botOwnSkillFolders, linkBotOwnSkills } from './bot-own-skills'
import { botSessionInstructions } from './bot-session-instructions'
import { createBotSessionMentions } from './bot-session-mentions'
import type { BotController } from './bot-controller'
import type { BotWorkRecord } from './bot-work-record'
import {
  botLinkedSkillsFolder,
  linkedSkillListing,
  linkedSkillProjects
} from './bot-skill-projects'
import { linkedSkillsSection, NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import type { Repo } from '../../shared/repository/repo-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  getBotProjectDisabledSkills,
  mergeBotEffectiveSkillRepoIds,
  resolveBotSessionEnv,
  type BotProjectRuntimeEnvStore
} from './bot-project-runtime-env'
import {
  appendBotBoundProjectInstructions,
  getBotMcpWorkspaceKey
} from './bot-project-session-context'

/** The agents that reload a watched skills folder mid-chat (checked on Claude 2.1.319, Codex 0.163). */
const LIVE_SKILLS_PROVIDERS = new Set(['claude', 'codex'])

/** A bot as the session host's wiring sees it. */
export type WiredBot = Bot

export function botStructuredSessionWiring(
  deps: BotProviderSwitchSyncOptions & {
    /** The host's bots, and its projects, which bots link for skills. */
    store: () => {
      getBots?: () => readonly Bot[]
      getRepos: () => readonly Repo[]
      getSettings?: () => Parameters<typeof botEffectiveLaunchOptions>[0]
    } & BotProjectRuntimeEnvStore
    /** First-run setup's end, each bot's MEMORY.md, and owner Home Chat composer-switch default sync. */
    bots: Pick<BotController, 'endFirstRun' | 'memory' | 'setHome'>
    /** The bot's chats as a turn end reads them. */
    chats: BotChatJournal
    /** Which worker a turn's conversation handed its code work to. */
    work: Pick<BotWorkRecord, 'turnNote' | 'handedOver' | 'turnEnded'>
    lookAround: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp' | 'lookTurnIsQuiet'>
    /** A turn ended: one that worked on another bot's request and left it unanswered tells that bot. */
    requestTurnEnded?: (sessionId: string, turnId: string, ended?: TurnEndedVerdict) => void
    /** A turn's reply is final, before work it started finishes: a group member's goes to its room. */
    turnReplied: (sessionId: string, turnId: string) => void
    /** The bots the host holds when this is installed; none when it has no store yet. */
    botsAtInstall?: readonly Bot[]
    /** What the bot's other chats did lately, as a turn of this chat may hear of it. */
    recentChats?: (botId: string, sessionId: string) => Promise<BotRecentChatsSection | null>
    /** The every-fifth-turn note on questions an owner chat left unanswered; null on other turns. */
    unansweredQuestionNote?: BotTurnNoteRead
    /** A bot's chats on this host, each with whether it takes mail, as `sessionId` asks. */
    botChats?: (bot: Bot, sessionId: string) => Promise<readonly BotChatRow[]>
    /** The bots on these paired servers as last read, without waiting on the network. */
    pairedBotRosters?: (servers: ReadonlySet<string>) => Promise<readonly KnownPairedBotRoster[]>
    /** A paired computer's name while it is connected; null otherwise. */
    clientName?: (installationId: string) => string | null
    /** Moves saved values an older Orca left behind out of reach; a launch waits for it. */
    scrubToolSecrets?: (bot: Bot, agent?: BotAgent) => Promise<void>
  }
): Required<
  Pick<
    StructuredAgentSessionRuntimeDeps,
    | 'resolveSessionInstructions'
    | 'resolveSessionEnv'
    | 'resolveSessionToolServers'
    | 'launchTools'
    | 'resolveSessionLinkedSkills'
    | 'resolveSessionOwnSkills'
    | 'prepareSessionLinkedSkills'
    | 'reportSessionLinkedSkills'
    | 'prepareSessionLaunch'
    | 'onProviderSwitched'
    | 'resolveDefaultTargetSelection'
    | 'turnContext'
    | 'readOnlySession'
    | 'quietTurnEnd'
    | 'isBotHome'
  >
> {
  const lookup = createBotLookupIndex(() => deps.store().getBots?.() ?? [])
  const botById = (botId: string): Bot | undefined => lookup.byId(botId)
  /** The projects & disabled skills each session's launch scanned, so a later change is detected. */
  const launchScans = new Map<
    string,
    { ids: readonly string[] | null; disabled?: ReadonlySet<string> }
  >()
  /** The tools each chat's running agent launched with; a chat with none here never refreshes.
   *  Zero-server launches are tracked separately so they cannot evict warm chats with MCP tools. */
  const launchedTools = createSessionLaunchedToolsStore()
  const launchedBotIds = new BoundedMap<string, string>({ maxEntries: 2_000 })
  const botKey = (id: string): string | undefined => {
    const bot = botById(launchedBotIds.get(id) ?? '')
    return bot ? getBotMcpWorkspaceKey(bot, deps.store()) : undefined
  }
  /** Chats whose agent loaded the bot's folder and rereads it: a change needs only the names. */
  const liveSkills = new Set<string>()
  const disabledOf = (bot: Bot | undefined, store = deps.store()) =>
    bot ? getBotProjectDisabledSkills(bot, store) : undefined
  const turnContext = createBotTurnContext(
    localBotHomeFilesystem,
    botFirstRun(botById, (botId) => deps.bots.endFirstRun(botId)),
    deps.chats,
    (sessionId, message) => deps.work.turnNote(sessionId, message),
    deps.bots.memory,
    {
      projects: (botId) => {
        const bot = botById(botId)
        const ids = bot ? mergeBotEffectiveSkillRepoIds(bot, deps.store()) : []
        return ids.length > 0 ? ids : null
      },
      launchScanned: (sessionId) => launchScans.get(sessionId)?.ids ?? null,
      disabledSkills: (id) => disabledOf(botById(id)),
      launchDisabledSkills: (sessionId) => launchScans.get(sessionId)?.disabled,
      listed: async (botId, projects, sessionId) => {
        const store = deps.store()
        const disabled = disabledOf(botById(botId), store)
        if (!liveSkills.has(sessionId)) {
          const linked = await linkedSkillListing(projects, store.getRepos(), disabled)
          return linkedSkillsSection(linked, linked)
        }
        // The running agent rereads the folder, so it is brought up to date before the names go.
        const linked = await linkedSkillProjects(
          { skillProjects: [...projects] },
          store.getRepos(),
          botLinkedSkillsFolder(botId),
          disabled
        )
        return linkedSkillsSection(linked.projects, [], true)
      }
    },
    deps.recentChats,
    deps.unansweredQuestionNote,
    (botId) => botById(botId)?.name ?? null
  )
  // The host's bots at install move their saved values out now, not when each next launches.
  deps.botsAtInstall?.forEach((bot) => {
    void deps
      .scrubToolSecrets?.(bot)
      .catch((error: unknown) =>
        console.warn(
          "[bots] moving a bot's saved tool values failed; its next launch retries",
          error
        )
      )
  })
  const botOfRecord = (record: AgentSessionRecord): Bot | null =>
    lookup.byHome(record.location.workspaceId)
  /** The bot's linked-skills folder brought up to date; rejects when it can't be. */
  const syncLinkedSkills = async (bot: Bot) => {
    const store = deps.store()
    const ids = mergeBotEffectiveSkillRepoIds(bot, store)
    const disabled = getBotProjectDisabledSkills(bot, store)
    return {
      linked: await linkedSkillProjects(
        { ...bot, skillProjects: ids },
        store.getRepos(),
        botLinkedSkillsFolder(bot.id),
        disabled
      ),
      ids,
      disabled
    }
  }
  const mentions = createBotSessionMentions({ botById, ...deps })
  return {
    resolveSessionInstructions: async (record, launchDirectory, linkedSkills, eachStart) => {
      const bot = botOfRecord(record)
      const base = await botSessionInstructions(
        turnContext,
        bot ? [bot] : [],
        { ...record, instructionsEachStart: eachStart },
        launchDirectory,
        linkedSkills
      )
      return appendBotBoundProjectInstructions(base, bot, deps.store())
    },
    resolveSessionEnv: (record) => resolveBotSessionEnv(botOfRecord(record), deps.store()),
    // The agent turned its roots down after launch: its next turn gets the list.
    reportSessionLinkedSkills: (sessionId, linkedSkills) => {
      // Later links reach it as a list with paths; an empty folder left it nothing to resend.
      liveSkills.delete(sessionId)
      if (linkedSkills !== null) {
        turnContext.linkedSkillsLaunched(sessionId, linkedSkills, false)
      }
    },
    // Every launch of a bot's chat, Look around too: a copy left in its config would be readable by it.
    prepareSessionLaunch: async (record) => {
      const bot = botOfRecord(record)
      if (bot) {
        const agent = botSessionAgent(bot.agent, record.provider)
        await deps.scrubToolSecrets?.(bot, agent)
        await linkBotOwnSkills(botHomeFolder(bot), { agent }).catch((error: unknown) => {
          console.warn("[bots] the bot's own skills could not be linked", bot.id, error)
        })
      }
    },
    ...createBotProviderSwitchWiring({
      ...deps,
      botOfRecord,
      getSettings: () => deps.store().getSettings?.() ?? {}
    }),
    // Every session: a bot's own tools in its home, and the host's MCP servers where they're on.
    resolveSessionToolServers: async (record, launchDirectory, relays, spawnToken) => {
      // Looked up once, so the tools and the keys go to the same bot.
      const bot = botOfRecord(record)
      const { tools, launched } = await sessionMcpLaunchTools(bot, record, launchDirectory, {
        relays,
        ...(spawnToken ? { spawnToken } : {}),
        isHostMcpEnabled: () => botOfRecord(record)?.hostMcpServers === true,
        ...(bot ? { workspaceKey: getBotMcpWorkspaceKey(bot, deps.store()) } : {})
      })
      launchedTools.set(record.sessionId, launched)
      if (launched && bot) {
        launchedBotIds.set(record.sessionId, bot.id)
      } else {
        launchedBotIds.delete(record.sessionId)
      }
      // A bot's chat gets that bot's keys, for this launch's fence.
      return withBotChatKeyEnv(tools, bot, record)
    },
    launchTools: {
      changed: async (id) => {
        const l = launchedTools.get(id)
        return l ? sessionLaunchToolsChanged(l, sessionHostMcpDelivered(id), botKey(id)) : false
      },
      outdated: (id) => {
        const l = launchedTools.get(id)
        return l !== undefined && sessionLaunchToolsOutdated(l)
      },
      hostChanges: async (id) => {
        const l = launchedTools.getWithServers(id)
        return l ? sessionHostMcpChanges(l, sessionHostMcpDelivered(id), botKey(id)) : new Map()
      }
    },
    resolveSessionOwnSkills: async (record) => {
      const bot = botOfRecord(record)
      return bot
        ? botOwnSkillFolders(botHomeFolder(bot)).catch((error: unknown) => {
            console.warn("[bots] the bot's own skills could not be read", bot.id, error)
            return []
          })
        : []
    },
    prepareSessionLinkedSkills: async (record) => {
      const bot = botOfRecord(record)
      return bot ? (await syncLinkedSkills(bot)).linked : NO_LINKED_SKILLS
    },
    resolveSessionLinkedSkills: async (record) => {
      const bot = botOfRecord(record)
      if (!bot) {
        return NO_LINKED_SKILLS
      }
      try {
        const { linked, ids, disabled } = await syncLinkedSkills(bot)
        launchScans.set(record.sessionId, { ids: ids.length > 0 ? ids : null, disabled })
        if (LIVE_SKILLS_PROVIDERS.has(record.provider)) {
          liveSkills.add(record.sessionId)
        } else {
          liveSkills.delete(record.sessionId)
        }
        return linked
      } catch (error) {
        // The chat starts without the folder; its turns list the skills instead.
        console.warn('[bots] linked project skills could not be prepared', bot.id, error)
        launchScans.delete(record.sessionId)
        liveSkills.delete(record.sessionId)
        return NO_LINKED_SKILLS
      }
    },
    turnContext: {
      ...turnContext,
      mentions,
      handedOver: (sessionId, message) => {
        deps.work.handedOver(sessionId, message)
        turnContext.handedOver?.(sessionId, message)
      },
      turnEnded: (sessionId, turnId, readItems, writeNote, ended) => {
        deps.work.turnEnded(sessionId)
        deps.requestTurnEnded?.(sessionId, turnId, ended)
        turnContext.turnEnded?.(sessionId, turnId, readItems, writeNote)
      },
      turnReplied: (sessionId, turnId, readItems) => {
        turnContext.turnReplied?.(sessionId, turnId, readItems)
        deps.turnReplied(sessionId, turnId)
      }
    },
    // A look reads through its allow-list; a tidy-up only replies, its new memory in its reply.
    readOnlySession: (sessionId) =>
      deps.lookAround.botOfLook(sessionId) !== null
        ? 'look-around'
        : deps.lookAround.botOfTidyUp(sessionId) !== null
          ? 'reply-only'
          : null,
    quietTurnEnd: (sessionId, outcome, usageLimited) =>
      deps.lookAround.lookTurnIsQuiet(sessionId, outcome, usageLimited === true),
    isBotHome: (workspaceId) => lookup.byHome(workspaceId) !== null
  }
}
