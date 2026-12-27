// Coordinates session-level own-skill linking (launch + watched Windows Antigravity mid-chat sync).
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot, BotAgent } from '../../../shared/bot-types'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botHomeFolder } from '../workspaces/bot-home'
import { linkBotOwnSkills } from './bot-own-skills'
import {
  isBotOwnSkillsSyncSuspended,
  registerBotOwnSkillsSuspendListener
} from './bot-own-skills-suspend'
import { attachBotSkillsWatcher, probeWatchedSkillsDir } from './bot-own-skills-watch'
import {
  computeSkillsSyncDelayMs,
  createBotSkillsWatchStore,
  hasPendingSkillsDirty,
  reconcileLaunchWatchState,
  settleSkillsWatchAfterSync,
  takePendingSkillsSyncBatch,
  WATCH_DEBOUNCE_MS,
  type BotSkillsWatch
} from './bot-own-skills-watch-store'
import { botSessionAgent } from '../turns/bot-preamble'

type TrackedRecord = Pick<AgentSessionRecord, 'sessionId' | 'provider' | 'location'>

const MAX_CONCURRENT_SYNC_BOTS = 4

export function createBotOwnSkillsTurnSync(deps: {
  botById: (botId: string) => Bot | undefined
  botOfRecord: (record: Pick<AgentSessionRecord, 'location'>) => Bot | null
  isReadOnlySession: (sessionId: string) => boolean
  scrubToolSecrets?: (bot: Bot, agent?: BotAgent) => Promise<void>
  platform: NodeJS.Platform
}) {
  const sessionProviders = new BoundedMap<string, { botId: string; provider: string }>({
    maxEntries: 2_000
  })
  const pendingBots = new Set<string>()
  const activeSyncs = new Map<string, Promise<void>>()
  const activeLaunches = new Map<string, Set<Promise<void>>>()
  let disposed = false

  const watches = createBotSkillsWatchStore({
    isActive: (botId) => activeSyncs.has(botId),
    onRemove: (botId) => pendingBots.delete(botId)
  })

  const isCurrent = (entry: BotSkillsWatch, gen: number): boolean =>
    !disposed && watches.get(entry.botId) === entry && entry.generation === gen

  const unregisterSuspend = registerBotOwnSkillsSuspendListener((botId) => {
    watches.remove(botId)
    const active = activeSyncs.get(botId)
    const pending = [...(active ? [active] : []), ...(activeLaunches.get(botId) ?? [])]
    return pending.length > 0 ? Promise.allSettled(pending).then(() => undefined) : undefined
  })

  const isEligibleWatch = (entry: BotSkillsWatch): boolean =>
    !disposed && watches.get(entry.botId) === entry && !isBotOwnSkillsSyncSuspended(entry.botId)

  const enqueueSync = (entry: BotSkillsWatch): void => {
    if (!isEligibleWatch(entry)) {
      return
    }
    if (activeSyncs.has(entry.botId)) {
      entry.flushRequested = true
      return
    }
    if (!hasPendingSkillsDirty(entry)) {
      return
    }
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer)
      entry.debounceTimer = null
    }
    pendingBots.add(entry.botId)
    pumpQueue()
  }

  const scheduleSync = (entry: BotSkillsWatch, delayMs = WATCH_DEBOUNCE_MS): void => {
    if (!isEligibleWatch(entry) || activeSyncs.has(entry.botId)) {
      return
    }
    if (delayMs <= 0) {
      enqueueSync(entry)
      return
    }
    if (entry.debounceTimer) {
      return
    }
    const timer = setTimeout(
      () => {
        entry.debounceTimer = null
        enqueueSync(entry)
      },
      computeSkillsSyncDelayMs(entry, delayMs)
    )
    timer.unref?.()
    entry.debounceTimer = timer
  }

  const attachHooks = {
    isCurrent,
    botExists: (botId: string) => deps.botById(botId) !== undefined,
    removeWatch: watches.remove,
    touchWatch: watches.touch,
    scheduleSync,
    enqueueSync
  }

  const botNeedsCopySync = (bot: Bot): boolean =>
    deps.platform === 'win32' &&
    (bot.agent === 'antigravity' ||
      [...sessionProviders.values()].some(
        (tracked) => tracked.botId === bot.id && tracked.provider === 'antigravity'
      ))

  const pumpQueue = (): void => {
    if (disposed) {
      pendingBots.clear()
      return
    }
    while (activeSyncs.size < MAX_CONCURRENT_SYNC_BOTS && pendingBots.size > 0) {
      const nextId = pendingBots.values().next().value
      if (nextId === undefined) {
        break
      }
      pendingBots.delete(nextId)
      const entry = isBotOwnSkillsSyncSuspended(nextId) ? undefined : watches.get(nextId)
      const bot = entry ? deps.botById(nextId) : undefined
      if (!entry || !bot || botHomeFolder(bot) !== entry.home || !botNeedsCopySync(bot)) {
        watches.remove(nextId)
        continue
      }
      const { shouldRun, changedEntries } = takePendingSkillsSyncBatch(entry)
      if (!shouldRun) {
        continue
      }
      const versionBeforeSync = entry.eventVersion
      let incomplete = false
      const run = linkBotOwnSkills(entry.home, {
        agent: 'antigravity',
        platform: deps.platform,
        agentsFolderOnly: true,
        createMissingSkillsDir: false,
        ...(changedEntries ? { changedEntries } : {}),
        onIncomplete: () => {
          incomplete = true
        }
      })
        .catch((error: unknown) => {
          if (!isDefinitiveAbsence(error) && deps.botById(nextId)) {
            incomplete = true
            console.warn("[bots] the bot's own skills could not be linked", nextId, error)
          }
        })
        .finally(() => {
          if (activeSyncs.get(nextId) === run) {
            activeSyncs.delete(nextId)
          }
          if (disposed || !deps.botById(nextId) || isBotOwnSkillsSyncSuspended(nextId)) {
            watches.remove(nextId)
          } else {
            settleSkillsWatchAfterSync({
              entry,
              current: watches.get(nextId),
              changedEntries,
              incomplete,
              hadNewEvents: entry.eventVersion !== versionBeforeSync,
              probeWatching: (target) => probeWatchedSkillsDir(target, attachHooks),
              enqueueSync,
              scheduleSync
            })
          }
          pumpQueue()
        })
      activeSyncs.set(nextId, run)
    }
  }

  const isCopyModeBot = (bot: Bot, provider?: string): boolean =>
    deps.platform === 'win32' &&
    (bot.agent === 'antigravity' || botSessionAgent(bot.agent, provider) === 'antigravity')

  const isEligibleCopyMode = (bot: Bot, sessionId: string, provider?: string): boolean =>
    !disposed &&
    !deps.isReadOnlySession(sessionId) &&
    !isBotOwnSkillsSyncSuspended(bot.id) &&
    isCopyModeBot(bot, provider)

  const copyModeBotOf = (sessionId: string): Bot | null => {
    if (deps.platform !== 'win32' || deps.isReadOnlySession(sessionId)) {
      return null
    }
    const liveRecord = readAgentSessionRecordStore()?.getRecord(sessionId)
    const tracked = sessionProviders.get(sessionId)
    const bot = liveRecord
      ? deps.botOfRecord(liveRecord)
      : (tracked && deps.botById(tracked.botId)) || null
    if (!bot) {
      if (tracked && !deps.botById(tracked.botId)) {
        watches.remove(tracked.botId)
      }
      return null
    }
    if (
      liveRecord &&
      (!tracked || tracked.botId !== bot.id || tracked.provider !== liveRecord.provider)
    ) {
      sessionProviders.set(sessionId, { botId: bot.id, provider: liveRecord.provider })
    }
    return isCopyModeBot(bot, liveRecord?.provider ?? tracked?.provider) ? bot : null
  }

  return {
    noteSession: (record: TrackedRecord): Bot | null => {
      const bot = deps.botOfRecord(record)
      if (!bot) {
        return null
      }
      sessionProviders.set(record.sessionId, { botId: bot.id, provider: record.provider })
      if (isEligibleCopyMode(bot, record.sessionId, record.provider) && !watches.has(bot.id)) {
        const entry = watches.getOrCreate(bot.id, botHomeFolder(bot))
        void attachBotSkillsWatcher(entry, true, attachHooks)
      }
      return bot
    },
    prepareSessionLaunch: async (record: AgentSessionRecord): Promise<void> => {
      const bot = deps.botOfRecord(record)
      if (!bot) {
        return
      }
      sessionProviders.set(record.sessionId, { botId: bot.id, provider: record.provider })
      const agent = botSessionAgent(bot.agent, record.provider)
      await deps.scrubToolSecrets?.(bot, agent)
      const home = botHomeFolder(bot)
      const copyMode = isEligibleCopyMode(bot, record.sessionId, record.provider)
      // Attach before linking so edits landing during the launch snapshot are never dropped.
      const watchBefore = copyMode ? watches.getOrCreate(bot.id, home) : null
      if (watchBefore && watchBefore.mode !== 'watching') {
        await attachBotSkillsWatcher(watchBefore, false, attachHooks)
      }
      const versionBefore = watchBefore?.eventVersion ?? 0
      const watchingBefore = watchBefore?.mode === 'watching'
      let linked = false
      let linkIncomplete = false
      const launchLink = linkBotOwnSkills(home, {
        agent: copyMode ? 'antigravity' : agent,
        platform: deps.platform,
        onIncomplete: () => {
          linkIncomplete = true
        }
      })
      const botLaunches = activeLaunches.get(bot.id) ?? new Set<Promise<void>>()
      botLaunches.add(launchLink)
      activeLaunches.set(bot.id, botLaunches)
      try {
        await launchLink
        linked = true
      } catch (error) {
        console.warn("[bots] the bot's own skills could not be linked", bot.id, error)
      } finally {
        botLaunches.delete(launchLink)
        if (botLaunches.size === 0) {
          activeLaunches.delete(bot.id)
        }
      }
      if (!copyMode || disposed || isBotOwnSkillsSyncSuspended(bot.id)) {
        return
      }
      const entry = watches.getOrCreate(bot.id, home)
      if (entry.mode !== 'watching') {
        const dirty = !linked || linkIncomplete || !watchingBefore || entry !== watchBefore
        await attachBotSkillsWatcher(entry, dirty, attachHooks)
      }
      reconcileLaunchWatchState({
        entry,
        watchBefore,
        watchingBefore,
        versionBefore,
        linked,
        linkIncomplete,
        scheduleSync
      })
    },
    turnReplied: (sessionId: string): void => {
      if (disposed) {
        return
      }
      const bot = copyModeBotOf(sessionId)
      if (!bot || isBotOwnSkillsSyncSuspended(bot.id)) {
        return
      }
      const home = botHomeFolder(bot)
      const existing = watches.get(bot.id)
      if (existing && existing.home === home) {
        watches.touch(existing)
        if (existing.mode === 'watching' || existing.mode === 'missing-skills-dir') {
          enqueueSync(existing)
          probeWatchedSkillsDir(existing, attachHooks)
        } else if (existing.mode !== 'attaching') {
          void attachBotSkillsWatcher(existing, true, attachHooks)
        }
        return
      }
      void attachBotSkillsWatcher(watches.getOrCreate(bot.id, home), true, attachHooks)
    },
    dispose: (): void => {
      disposed = true
      unregisterSuspend()
      watches.clearAll()
      pendingBots.clear()
    }
  }
}
