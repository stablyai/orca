// A host's structured-session wiring for bots: preambles, own tools, the turn context, and look-around turns.
import type { Bot, BotAgent } from '../../../shared/bot-types'
import {
  createBotProviderSwitchWiring,
  type BotProviderSwitchSyncOptions
} from './bot-provider-switch-sync'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { KnownPairedBotRoster } from '../hosts/paired-bot-rosters'
import type { StructuredAgentSessionRuntimeDeps } from '../../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import { botHomeFolder, localBotHomeFilesystem } from '../workspaces/bot-home'
import { createBotContextClearedHook } from '../workspaces/bot-home-clear'
import type { botEffectiveLaunchOptions } from './bot-start-options'
import type { NewChatPermissionSettings } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { BotChatRow } from '../../../shared/bots/chats/bot-chat-row'
import { createBotLookupIndex } from '../../../shared/bots/core/bot-lookup-index'
import type { BotLookAroundStore } from '../look-around/bot-look-around-store'
import type { BotTurnNoteRead } from '../items/bot-idle-items-note'
import {
  createSessionLaunchedToolsStore,
  sessionHostMcpChanges,
  sessionLaunchToolsChanged,
  sessionLaunchToolsOutdated,
  sessionMcpLaunchTools
} from '../../mcp-servers/session-mcp-launch'
import { sessionHostMcpDelivered } from '../../mcp-servers/session-host-mcp-delivery'
import {
  botWorkChoices,
  type BotWorkChoiceDefaults,
  type BotWorkChoices
} from '#shared/bots/settings/bot-work-choices'
import { createBotTurnContext } from '../turns/bot-turn-context'
import type { TurnEndedVerdict } from '../../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { BotChatJournal } from '../turns/bot-turn-rows'
import { createBotOwnSkillsTurnSync } from '../skills/bot-own-skills-turn-sync'
import type { BotWriterLines } from '../turns/bot-writer-line'
import type { BotTurnNotes } from '../turns/bot-turn-notes'
import { botFirstRun } from '../turns/bot-first-run'
import { botOwnSkillFolders } from '../skills/bot-own-skills'
import {
  botTurnChatApps,
  createBotSessionInstructionsResolver,
  isWorkerSession
} from './bot-session-instructions'
import { createBotSessionMentions } from '../turns/bot-session-mentions'
import type { BotController } from '../core/bot-controller'
import type { BotWorkRecord } from '../work/bot-work-record'
import {
  assertLinkedSkillsRead,
  botLinkedSkillsFolder,
  linkedSkillListing,
  linkedSkillProjects
} from '../skills/bot-skill-projects'
import { createOfflineSkillsNotes } from '../skills/bot-offline-skills-note'
import { linkedSkillsSection, NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import type { Repo } from '../../../shared/repository/repo-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  getBotProjectDisabledSkills,
  mergeBotEffectiveSkillRepoIds,
  resolveBotSessionEnv,
  type BotProjectRuntimeEnvStore
} from '../workspaces/bot-project-runtime-env'
import {
  botLinkedProjectsKey,
  buildBotLinkedFolderProjectsInstructions,
  getBotMcpWorkspaceKey
} from '../workspaces/bot-project-session-context'
import type { BotOwnNames } from '#shared/bots/access/bot-own-names'
import type { SessionPartyReader } from '../../runtime/orchestration/addressing/session-party-reader'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { botIdOfWorkerSession } from './bot-session-owner'

type WorkerSessionRecords = Pick<AgentSessionRecordReader, 'getRecord'> &
  Partial<
    Pick<
      AgentSessionRecordReader,
      'listRecords' | 'lineageRevision' | 'listClearedFrom' | 'latestClearedFrom'
    >
  >

type WorkerSessionOwnerDb = SessionPartyReader & {
  dispatchLookup: SessionPartyReader['dispatchLookup'] & {
    getLatestDispatchForAssigneeSession?: OrchestrationDb['dispatchLookup']['getLatestDispatchForAssigneeSession']
  }
  dispatches?: Pick<OrchestrationDb['dispatches'], 'getDispatchContextById'>
}

/** The agents that reload a watched skills folder mid-chat (checked on Claude 2.1.319, Codex 0.163). */
const LIVE_SKILLS_PROVIDERS = new Set(['claude', 'codex'])

/** A bot as the session host's wiring sees it. */
export type WiredBot = Bot

export function botStructuredSessionWiring(
  deps: BotProviderSwitchSyncOptions & {
    /** The host's bots, and its projects, which bots link for skills. */
    store: () => {
      getBots: () => readonly Bot[]
      getRepos: () => readonly Repo[]
      getSettings?: () => Parameters<typeof botEffectiveLaunchOptions>[0] &
        NewChatPermissionSettings &
        BotWorkChoiceDefaults
    } & BotProjectRuntimeEnvStore
    /** First-run setup's end, each bot's MEMORY.md, and what a Home Chat's switch or clear saves. */
    bots: Pick<BotController, 'endFirstRun' | 'memory' | 'soul' | 'setHome' | 'homeCleared'>
    /** The bot's chats as a turn end reads them. */
    chats: BotChatJournal
    /** Which worker a turn's conversation handed its code work to. */
    work: Pick<BotWorkRecord, 'turnNote' | 'handedOver' | 'turnEnded'>
    lookAround: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp' | 'lookTurnIsQuiet'>
    /** A turn ended: one that worked on another bot's request and left it unanswered tells that bot. */
    requestTurnEnded?: (sessionId: string, turnId: string, ended?: TurnEndedVerdict) => void
    /** A turn's reply is final, before work it started finishes: a group member's goes to its room. */
    turnReplied: (sessionId: string, turnId: string, placed?: Promise<void>) => void
    /** The bots the host holds when this is installed; none when it has no store yet. */
    botsAtInstall?: readonly Bot[]
    /** What the bot's other chats did lately, as a turn of this chat may hear of it. */
    recentChats?: BotTurnNotes['recentChats']
    /** The every-fifth-turn note on questions an owner chat left unanswered; null on other turns. */
    unansweredQuestionNote?: BotTurnNoteRead
    writerLines?: Pick<BotWriterLines, 'line' | 'forget'>
    /** A bot's chats on this host, each with whether it takes mail, as `sessionId` asks. */
    botChats?: (bot: Bot, sessionId: string) => Promise<readonly BotChatRow[]>
    /** The bots on these paired servers as last read, without waiting on the network. */
    pairedBotRosters?: (servers: ReadonlySet<string>) => Promise<readonly KnownPairedBotRoster[]>
    /** A paired computer's name while it is connected; null otherwise. */
    clientName?: (installationId: string) => string | null
    /** Moves saved values an older Orca left behind out of reach; a launch waits for it. */
    scrubToolSecrets?: (bot: Bot, agent?: BotAgent) => Promise<void>
    /** Connected iMessage bot id on this host, if paired. */
    imessageBotId?: () => string | null
    /** Whether Orca Cloud lists Teams for this host's account. */
    cloudHasTeams?: () => boolean
    /** Whether it hands a bot's post in Teams to the bots it names. */
    teamsBotsHear?: () => boolean
    /** As whom a bot works in a chat, as last read; `sessionId` once the chat runs. */
    ownNames?: (bot: Bot, chat: { agent: BotAgent; sessionId?: string }) => BotOwnNames | undefined
    /** The orchestration database, once one exists: it names the workers started in a bot's home. */
    orchestrationDb?: () => WorkerSessionOwnerDb | null
    /** The structured session records, when a test needs to supply its own reader. */
    sessionRecords?: () => WorkerSessionRecords | null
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
    | 'onContextCleared'
    | 'resolveDefaultTargetSelection'
    | 'configuredPermissionMode'
    | 'turnContext'
    | 'readOnlySession'
    | 'quietTurnEnd'
    | 'isBotHome'
  >
> {
  const lookup = createBotLookupIndex(() => deps.store().getBots())
  const botById = (botId: string) => lookup.byId(botId)
  const withChoices = (bot: Bot, sessionId?: string) => ({
    ...bot,
    choices: botWorkChoices(bot, deps.store().getSettings?.()),
    teamsBotsHear: deps.teamsBotsHear?.(),
    ownNames: (agent: BotAgent) => deps.ownNames?.(bot, { agent, sessionId })
  })
  const rulesOwner = (botId: string, sessionId?: string) => {
    const bot = botById(botId)
    return bot ? withChoices(bot, sessionId) : null
  }
  const botOfRecord = (r: Pick<AgentSessionRecord, 'location'>) =>
    lookup.byHome(r.location.workspaceId)
  const workerBotOfRecord = (record: Pick<AgentSessionRecord, 'sessionId'>): Bot | null => {
    const db = deps.orchestrationDb?.()
    const dispatchForSession = db?.dispatchLookup.getLatestDispatchForAssigneeSession
    if (!db || typeof dispatchForSession !== 'function') {
      return null
    }
    const records = (deps.sessionRecords ?? readAgentSessionRecordStore)()
    const rootSession = (sessionId: string): string => {
      if (!records || !isOrcaSessionId(sessionId)) {
        return sessionId
      }
      const { listRecords, lineageRevision, listClearedFrom, latestClearedFrom } = records
      return canonicalOrcaSessionId(sessionId, {
        listRecords: () => listRecords?.() ?? [],
        ...(lineageRevision ? { lineageRevision: () => lineageRevision() } : {}),
        ...(listClearedFrom ? { listClearedFrom: (id) => listClearedFrom(id) } : {}),
        ...(latestClearedFrom ? { latestClearedFrom: (id) => latestClearedFrom(id) } : {})
      })
    }
    const id = botIdOfWorkerSession(
      {
        dispatchForSession: (sessionId) =>
          dispatchForSession.call(db.dispatchLookup, rootSession(sessionId)),
        dispatchById: (dispatchId) => db.dispatches?.getDispatchContextById(dispatchId),
        record: (sessionId) => records?.getRecord(rootSession(sessionId)) ?? null,
        bots: () => deps.store().getBots()
      },
      record.sessionId
    )
    return id ? (botById(id) ?? null) : null
  }
  const contextBotOfRecord = (
    record: Pick<AgentSessionRecord, 'sessionId' | 'location'>
  ): Bot | null => botOfRecord(record) ?? workerBotOfRecord(record)
  const readOnlySession = (id: string): 'look-around' | 'reply-only' | null =>
    deps.lookAround.botOfLook(id) !== null
      ? 'look-around'
      : deps.lookAround.botOfTidyUp(id) !== null
        ? 'reply-only'
        : null
  const ownSkills = createBotOwnSkillsTurnSync({
    botById,
    botOfRecord,
    isReadOnlySession: (id) => readOnlySession(id) !== null,
    scrubToolSecrets: deps.scrubToolSecrets,
    platform: deps.platform ?? process.platform
  })
  const launchScans = new Map<
    string,
    {
      ids: readonly string[] | null
      disabled?: ReadonlySet<string>
      codeWork: BotWorkChoices['codeWork']
    }
  >()
  const offlineSkills = createOfflineSkillsNotes()
  const launchedTools = createSessionLaunchedToolsStore()
  const launchedBotIds = new BoundedMap<string, string>({ maxEntries: 2_000 })
  const botKey = (id: string) => {
    const bot = botById(launchedBotIds.get(id) ?? '')
    return bot ? getBotMcpWorkspaceKey(bot, deps.store()) : undefined
  }
  const liveSkills = new Set<string>()
  const disabledOf = (bot: Bot | undefined, store = deps.store()) =>
    bot ? getBotProjectDisabledSkills(bot, store) : undefined
  const turnContext = createBotTurnContext(
    localBotHomeFilesystem,
    botFirstRun(botById, (botId) => deps.bots.endFirstRun(botId)),
    deps.chats,
    (sessionId, message) =>
      deps.work.turnNote(sessionId, message, (botId) => rulesOwner(botId)?.choices),
    deps.bots,
    {
      projects: (botId) => {
        const bot = botById(botId)
        const ids = bot ? mergeBotEffectiveSkillRepoIds(bot, deps.store()) : []
        return ids.length > 0 ? ids : null
      },
      launchScanned: (sessionId) => launchScans.get(sessionId)?.ids ?? null,
      disabledSkills: (id) => disabledOf(botById(id)),
      launchDisabledSkills: (sessionId) => launchScans.get(sessionId)?.disabled,
      codeWork: (botId) => rulesOwner(botId)?.choices.codeWork,
      launchCodeWork: (sessionId) => launchScans.get(sessionId)?.codeWork,
      listed: async (botId, projects, sessionId, forWorker) => {
        const store = deps.store()
        const disabled = disabledOf(botById(botId), store)
        const owner = rulesOwner(botId)
        if (!owner) {
          return null
        }
        const { codeWork } = owner.choices
        const list = async () => {
          const linked = await linkedSkillListing(projects, store.getRepos(), disabled)
          return linkedSkillsSection({ projects: linked, forWorker, codeWork }, linked)
        }
        if (!liveSkills.has(sessionId)) {
          return list()
        }
        // The running agent rereads the folder, so it is brought up to date before the names go.
        const synced = await linkedSkillProjects(
          { skillProjects: [...projects] },
          store.getRepos(),
          botLinkedSkillsFolder(botId),
          disabled
        ).catch((error: unknown) => {
          console.warn('[bots] linked project skills could not be linked', botId, error)
          return null
        })
        if (!synced) {
          return list()
        }
        const { linked, unread } = synced
        assertLinkedSkillsRead(unread)
        return linkedSkillsSection({ ...linked, forWorker, codeWork }, [], true)
      }
    },
    deps.recentChats,
    deps.unansweredQuestionNote,
    rulesOwner,
    undefined,
    botTurnChatApps(botById, deps),
    {
      key: (botId) => {
        const bot = botById(botId)
        return bot ? botLinkedProjectsKey(bot, deps.store()) : null
      },
      section: async (botId) => {
        const bot = botById(botId)
        return bot ? buildBotLinkedFolderProjectsInstructions(bot, deps.store()) : null
      }
    }
  )
  // The host's bots at install move their saved values out now, not when each next launches.
  deps.botsAtInstall?.forEach((bot) => {
    void deps.scrubToolSecrets?.(bot).catch((error: unknown) => {
      console.warn("[bots] moving a bot's saved tool values failed; its next launch retries", error)
    })
  })
  /** The bot's linked-skills folder brought up to date; rejects when it can't be. */
  const syncLinkedSkills = async (bot: Bot) => {
    const store = deps.store()
    const ids = mergeBotEffectiveSkillRepoIds(bot, store)
    const disabled = getBotProjectDisabledSkills(bot, store)
    const { linked, unread, offline } = await linkedSkillProjects(
      { ...bot, skillProjects: ids },
      store.getRepos(),
      botLinkedSkillsFolder(bot.id),
      disabled
    )
    // An unread project counts as not scanned, so a turn lists it once its distro runs.
    return {
      linked: { ...linked, codeWork: withChoices(bot).choices.codeWork },
      ids: ids.filter((id) => !unread.includes(id)),
      disabled,
      offline
    }
  }
  const mentions = createBotSessionMentions({ botById, ...deps })
  const sessionInstructions = createBotSessionInstructionsResolver(turnContext, deps)
  return {
    resolveSessionInstructions: (record, ...launch) => {
      deps.writerLines?.forget(record.sessionId)
      turnContext.starting(record.sessionId)
      const bot = ownSkills.noteSession(record) ?? workerBotOfRecord(record)
      return sessionInstructions(bot ? withChoices(bot) : null, record, ...launch)
    },
    resolveSessionEnv: (record, launch) =>
      resolveBotSessionEnv(botOfRecord(record), deps.store(), record.provider, launch),
    // The agent turned its roots down after launch: its next turn gets the list.
    reportSessionLinkedSkills: (sessionId, linkedSkills) => {
      // Later links reach it as a list with paths; an empty folder left it nothing to resend.
      liveSkills.delete(sessionId)
      if (linkedSkills !== null) {
        turnContext.linkedSkillsLaunched(sessionId, linkedSkills, false)
      }
    },
    // Every launch of a bot's chat, Look around too: a copy left in its config would be readable by it.
    prepareSessionLaunch: ownSkills.prepareSessionLaunch,
    ...createBotProviderSwitchWiring({
      ...deps,
      botOfRecord,
      onSessionObserved: ownSkills.noteSession,
      getSettings: () => deps.store().getSettings?.() ?? {}
    }),
    onContextCleared: createBotContextClearedHook({ ...deps, botOfRecord }),
    // Every session: a bot's own tools in its home, and the host's MCP servers where they're on.
    resolveSessionToolServers: async (record, launchDirectory, relays, spawnToken) => {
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
      return tools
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
      const bot = contextBotOfRecord(record)
      return bot ? (await syncLinkedSkills(bot)).linked : NO_LINKED_SKILLS
    },
    resolveSessionLinkedSkills: async (record) => {
      const bot = contextBotOfRecord(record)
      if (!bot) {
        return NO_LINKED_SKILLS
      }
      try {
        const { linked, ids, disabled, offline } = await syncLinkedSkills(bot)
        offlineSkills.launched(record.sessionId, bot.name, offline)
        const { codeWork } = linked
        launchScans.set(record.sessionId, { ids: ids.length > 0 ? ids : null, disabled, codeWork })
        if (LIVE_SKILLS_PROVIDERS.has(record.provider)) {
          liveSkills.add(record.sessionId)
        } else {
          liveSkills.delete(record.sessionId)
        }
        return { ...linked, forWorker: isWorkerSession(record.sessionId, deps.orchestrationDb) }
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
      plan: (sessionId, ...turn) =>
        offlineSkills.withNote(sessionId, turnContext.plan(sessionId, ...turn)),
      launchUpdate: (sessionId, ...turn) =>
        offlineSkills.withNote(
          sessionId,
          turnContext.launchUpdate?.(sessionId, ...turn) ?? Promise.resolve(null)
        ),
      mentions,
      writerLine: deps.writerLines?.line,
      compacted: (sessionId, ...context) => {
        deps.writerLines?.forget(sessionId)
        turnContext.compacted?.(sessionId, ...context)
      },
      unrun: (sessionId, id) => {
        deps.writerLines?.forget(sessionId)
        return turnContext.unrun?.(sessionId, id)
      },
      handedOver: (sessionId, message) => {
        deps.work.handedOver(sessionId, message)
        turnContext.handedOver?.(sessionId, message)
      },
      turnEnded: (sessionId, turnId, readItems, writeNote, ended, recordKeys) => {
        deps.work.turnEnded(sessionId)
        deps.requestTurnEnded?.(sessionId, turnId, ended)
        turnContext.turnEnded?.(sessionId, turnId, readItems, writeNote, ended, recordKeys)
      },
      turnReplied: (sessionId, turnId, readItems, placed) => {
        ownSkills.turnReplied(sessionId)
        turnContext.turnReplied?.(sessionId, turnId, readItems)
        deps.turnReplied(sessionId, turnId, placed)
      },
      dispose: ownSkills.dispose
    },
    readOnlySession,
    quietTurnEnd: (id, outcome, usageLimited) =>
      deps.lookAround.lookTurnIsQuiet(id, outcome, usageLimited === true),
    isBotHome: (workspaceId) => lookup.byHome(workspaceId) !== null
  }
}
