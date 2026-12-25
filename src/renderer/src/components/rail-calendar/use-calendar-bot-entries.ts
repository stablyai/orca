import { useCallback, useEffect, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { openBotAutomation } from '@/components/bots/bot-automation-open'
import { openBotHomeTab, useBots } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import {
  getAutomationHostTargetKey,
  getAutomationListedTargetFromHostId,
  listAutomationsForTarget,
  type AutomationHostTarget
} from '@/components/automations/hosts/automation-host-client'
import type { BotItemsListRead } from '#shared/bots/bot-item-schema'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  mapAutomationsToCalendarEntries,
  mapBotItemsToCalendarEntries,
  sortCalendarBotEntries,
  type CalendarBotEntry
} from './calendar-bot-sources'

export type CalendarBotSourcesState = {
  entries: CalendarBotEntry[]
  loading: boolean
  hasRealData: boolean
  refresh: () => void
  openEntryTarget: (entry: CalendarBotEntry) => void
}

const MAX_BOTS_TO_QUERY = 24

function collectAutomationTargets(
  hostIds: readonly string[],
  runtimeEnvironments: readonly { id: string }[]
): AutomationHostTarget[] {
  const seen = new Set<string>()
  const targets: AutomationHostTarget[] = []
  for (const hostId of [LOCAL_EXECUTION_HOST_ID, ...hostIds]) {
    const target = getAutomationListedTargetFromHostId(hostId, { runtimeEnvironments })
    const key = getAutomationHostTargetKey(target)
    if (!seen.has(key)) {
      seen.add(key)
      targets.push(target)
    }
  }
  return targets
}

export function useCalendarBotEntries(fallbackBotLabel: string): CalendarBotSourcesState {
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const bots = useBots(true)
  const [entries, setEntries] = useState<CalendarBotEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [reloadNonce, setReloadNonce] = useState(0)

  const refresh = useCallback(() => {
    setReloadNonce((count) => count + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)

    const loadAll = async (): Promise<void> => {
      const queriedBots = bots.slice(0, MAX_BOTS_TO_QUERY)
      const automationTargets = collectAutomationTargets(
        queriedBots.map((bot) => bot.hostId),
        runtimeEnvironments
      )
      const automationPromises = automationTargets.map((target) =>
        listAutomationsForTarget(target).catch(() => [])
      )
      const itemsPromises = queriedBots.map((bot) =>
        callBotRpc<BotItemsListRead>(bot, 'bots.items.owner.list', {
          botId: bot.id,
          summary: true
        })
          .then((read) => mapBotItemsToCalendarEntries(read.items ?? [], bot, fallbackBotLabel))
          .catch((): CalendarBotEntry[] => [])
      )

      const [automationLists, botItemLists] = await Promise.all([
        Promise.all(automationPromises),
        Promise.all(itemsPromises)
      ])
      if (cancelled) {
        return
      }
      const automationEntries = mapAutomationsToCalendarEntries(
        automationLists.flat(),
        bots,
        fallbackBotLabel
      )
      const merged = sortCalendarBotEntries([...automationEntries, ...botItemLists.flat()])
      setEntries(merged)
      setLoading(false)
    }

    void loadAll()
    return () => {
      cancelled = true
    }
  }, [runtimeEnvironments, bots, fallbackBotLabel, reloadNonce])

  const openEntryTarget = useCallback(
    (entry: CalendarBotEntry) => {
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
    hasRealData: entries.length > 0,
    refresh,
    openEntryTarget
  }
}
