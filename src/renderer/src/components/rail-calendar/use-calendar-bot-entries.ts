import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { openBotAutomation } from '@/components/bots/automations/bot-automation-open'
import { openBotHomeTab, subscribeToBotChanges, useBots } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import {
  getAutomationHostTargetKey,
  getAutomationListedTargetFromHostId,
  listAutomationsForTarget,
  type AutomationHostTarget
} from '@/components/automations/hosts/automation-host-client'
import { subscribeAutomationHostInvalidation } from '@/components/automations/hosts/automation-host-invalidation-window-events'
import type { BotItemsListRead } from '#shared/bots/items/bot-item-schema'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  mapAutomationsToCalendarEntries,
  mapBotItemsToCalendarEntries,
  runWithConcurrencyLimit,
  sortCalendarBotEntries,
  type CalendarBotEntry
} from './calendar-bot-sources'

export type CalendarBotSourcesState = {
  entries: CalendarBotEntry[]
  loading: boolean
  loadError: boolean
  hasRealData: boolean
  refresh: () => void
  canOpenEntryTarget: (entry: CalendarBotEntry) => boolean
  openEntryTarget: (entry: CalendarBotEntry) => void
}

type SourceFetchResult = {
  sourceKey: string
  ok: boolean
  entries: CalendarBotEntry[]
}

const BOT_QUERY_CONCURRENCY = 6
const INVALIDATION_DEBOUNCE_MS = 250

export function collectCalendarAutomationTargets(
  hostIds: readonly string[],
  runtimeEnvironments: readonly { id: string }[]
): AutomationHostTarget[] {
  const seen = new Set<string>()
  const targets: AutomationHostTarget[] = []
  const addTarget = (target: AutomationHostTarget): void => {
    const key = getAutomationHostTargetKey(target)
    if (!seen.has(key)) {
      seen.add(key)
      targets.push(target)
    }
  }
  for (const environment of runtimeEnvironments) {
    const envId = environment.id.trim()
    if (envId) {
      addTarget({ kind: 'environment', environmentId: envId })
    }
  }
  for (const hostId of [LOCAL_EXECUTION_HOST_ID, ...hostIds]) {
    addTarget(getAutomationListedTargetFromHostId(hostId, { runtimeEnvironments }))
  }
  return targets
}

function subscribeCalendarBotInvalidations(onInvalidate: () => void): () => void {
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleRefresh = (): void => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      onInvalidate()
    }, INVALIDATION_DEBOUNCE_MS)
  }

  const stopBotsChanged = onBotsChanged(scheduleRefresh, undefined, {
    kinds: ['items', 'workers', 'automations', 'bot']
  })
  const stopBotSnapshot = subscribeToBotChanges(scheduleRefresh)
  const stopAutomations = subscribeAutomationHostInvalidation(scheduleRefresh)

  return () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
    }
    stopBotsChanged()
    stopBotSnapshot()
    stopAutomations()
  }
}

export function useCalendarBotEntries(fallbackBotLabel: string): CalendarBotSourcesState {
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const bots = useBots(true)
  const [entries, setEntries] = useState<CalendarBotEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)
  const sourceCacheRef = useRef<Map<string, CalendarBotEntry[]>>(new Map())

  const refresh = useCallback(() => {
    setReloadNonce((count) => count + 1)
  }, [])

  useEffect(
    () =>
      subscribeCalendarBotInvalidations(() => {
        setReloadNonce((count) => count + 1)
      }),
    []
  )

  useEffect(() => {
    let cancelled = false
    setLoading(true)

    const loadAll = async (): Promise<void> => {
      const automationTargets = collectCalendarAutomationTargets(
        bots.map((bot) => bot.hostId),
        runtimeEnvironments
      )
      const activeSourceKeys = new Set<string>()
      let anyFailed = false

      const automationTask = runWithConcurrencyLimit(
        automationTargets,
        BOT_QUERY_CONCURRENCY,
        async (target): Promise<SourceFetchResult> => {
          const sourceKey = `auto:${getAutomationHostTargetKey(target)}`
          activeSourceKeys.add(sourceKey)
          try {
            const list = await listAutomationsForTarget(target)
            return {
              sourceKey,
              ok: true,
              entries: mapAutomationsToCalendarEntries(list, bots, fallbackBotLabel, target)
            }
          } catch {
            return { sourceKey, ok: false, entries: [] }
          }
        },
        () => cancelled
      )

      const botItemsTask = runWithConcurrencyLimit(
        bots,
        BOT_QUERY_CONCURRENCY,
        async (bot): Promise<SourceFetchResult> => {
          const sourceKey = `bot:${bot.hostId}:${bot.id}`
          activeSourceKeys.add(sourceKey)
          try {
            const read = await callBotRpc<BotItemsListRead>(bot, 'bots.items.owner.list', {
              botId: bot.id,
              summary: true
            })
            return {
              sourceKey,
              ok: true,
              entries: mapBotItemsToCalendarEntries(read.items ?? [], bot, fallbackBotLabel)
            }
          } catch {
            return { sourceKey, ok: false, entries: [] }
          }
        },
        () => cancelled
      )

      const [automationResults, botItemResults] = await Promise.all([automationTask, botItemsTask])
      if (cancelled) {
        return
      }

      const cache = sourceCacheRef.current
      for (const existingKey of Array.from(cache.keys())) {
        if (!activeSourceKeys.has(existingKey)) {
          cache.delete(existingKey)
        }
      }
      for (const result of [...automationResults, ...botItemResults]) {
        if (!result) {
          continue
        }
        if (result.ok) {
          cache.set(result.sourceKey, result.entries)
        } else {
          anyFailed = true
        }
      }

      const merged = sortCalendarBotEntries(Array.from(cache.values()).flat())
      setEntries(merged)
      setLoadError(anyFailed)
      setLoading(false)
    }

    void loadAll()
    return () => {
      cancelled = true
    }
  }, [runtimeEnvironments, bots, fallbackBotLabel, reloadNonce])

  const canOpenEntryTarget = useCallback(
    (entry: CalendarBotEntry): boolean => {
      if (entry.isOneShotWait || entry.kind === 'bot-item') {
        return Boolean(
          entry.botId && bots.some((bot) => bot.id === entry.botId && bot.hostId === entry.hostId)
        )
      }
      return true
    },
    [bots]
  )

  const openEntryTarget = useCallback(
    (entry: CalendarBotEntry) => {
      if (entry.isOneShotWait) {
        if (entry.botId) {
          const matchedBot = bots.find(
            (bot) => bot.id === entry.botId && bot.hostId === entry.hostId
          )
          if (matchedBot) {
            void openBotHomeTab(matchedBot)
          }
        }
        return
      }
      if (entry.kind === 'automation') {
        if (entry.automationId) {
          openBotAutomation(entry.hostId, entry.automationId, null)
        } else {
          useAppStore.getState().openAutomationsPage()
        }
        return
      }
      if (entry.botId) {
        const matchedBot = bots.find((bot) => bot.id === entry.botId && bot.hostId === entry.hostId)
        if (matchedBot) {
          void openBotHomeTab(matchedBot)
          return
        }
      }
      useAppStore.getState().openAutomationsPage()
    },
    [bots]
  )

  return {
    entries,
    loading,
    loadError,
    hasRealData: entries.length > 0,
    refresh,
    canOpenEntryTarget,
    openEntryTarget
  }
}
