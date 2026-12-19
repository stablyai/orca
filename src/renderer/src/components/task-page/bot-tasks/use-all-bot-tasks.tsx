import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { useBotHostLabels } from '../../bots/use-bot-host-label'
import { useBotItems, type BotItemsRead } from '../../bots/items/use-bot-items'
import { dedupeAndSortBotTasks, type BotTaskEntry } from './bot-tasks-filtering'

type BotItemsReport = {
  bot: Bot
  read: BotItemsRead | null
  landed: boolean
  failed: boolean
  offline: boolean
  retry: () => void
}

const BotItemsReader = memo(function BotItemsReader({
  bot,
  onReport
}: {
  bot: Bot
  onReport: (key: string, report: BotItemsReport | null) => void
}): null {
  const key = botRefKey(bot)
  const { read, landed, state, refreshFailed, retry } = useBotItems(bot)
  const offline = useBotHostOffline(bot.hostId)
  const failed = state === 'failed' || refreshFailed

  useEffect(() => {
    onReport(key, { bot, read, landed, failed, offline, retry })
  }, [key, bot, read, landed, failed, offline, retry, onReport])

  useEffect(() => () => onReport(key, null), [key, onReport])

  return null
})

export type BotTasksMachine = {
  hostId: ExecutionHostId
  label: string
  botCount: number
  offline: boolean
}

export type AllBotTasksState = {
  bots: readonly Bot[]
  hostLabels: ReadonlyMap<ExecutionHostId, string>
  machines: readonly BotTasksMachine[]
  multiMachine: boolean
  entries: readonly BotTaskEntry[]
  loading: boolean
  anyFailed: boolean
  retryFailed: () => void
  readers: React.ReactNode
}

/** Aggregates Bot Items across every local, paired, and relayed bot via live `useBotItems` readers. */
export function useAllBotTasks(now?: number): AllBotTasksState {
  const t = useTranslate()
  const bots = useBots()
  const hostLabels = useBotHostLabels(useMemo(() => bots.map((bot) => bot.hostId), [bots]))
  const [reports, setReports] = useState<ReadonlyMap<string, BotItemsReport>>(() => new Map())

  const pendingRef = useRef(new Map<string, BotItemsReport | null>())
  const frameRef = useRef<number | null>(null)
  const mountedRef = useRef(false)

  const flush = useCallback(() => {
    frameRef.current = null
    if (pendingRef.current.size === 0) {
      return
    }
    const batch = [...pendingRef.current]
    pendingRef.current.clear()
    setReports((previous) => {
      const next = new Map(previous)
      for (const [key, value] of batch) {
        if (value === null) {
          next.delete(key)
        } else {
          next.set(key, value)
        }
      }
      return next
    })
  }, [])

  useEffect(() => {
    mountedRef.current = true
    flush()
    return () => {
      mountedRef.current = false
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
        frameRef.current = null
      }
    }
  }, [flush])

  const onReport = useCallback(
    (key: string, report: BotItemsReport | null) => {
      pendingRef.current.set(key, report)
      if (mountedRef.current && frameRef.current === null) {
        frameRef.current = requestAnimationFrame(flush)
      }
    },
    [flush]
  )

  const localLabel = t('bots.items.thisComputer', 'This Mac')
  const machines = useMemo<BotTasksMachine[]>(() => {
    const byHost = new Map<ExecutionHostId, BotTasksMachine>()
    for (const bot of bots) {
      const existing = byHost.get(bot.hostId)
      const report = reports.get(botRefKey(bot))
      if (existing) {
        existing.botCount += 1
        existing.offline = existing.offline && (report?.offline ?? false)
      } else {
        byHost.set(bot.hostId, {
          hostId: bot.hostId,
          label:
            bot.hostId === LOCAL_EXECUTION_HOST_ID
              ? (hostLabels.get(bot.hostId) ?? localLabel)
              : (hostLabels.get(bot.hostId) ?? bot.hostId),
          botCount: 1,
          offline: report?.offline ?? false
        })
      }
    }
    return [...byHost.values()]
  }, [bots, hostLabels, localLabel, reports])

  const entries = useMemo(() => {
    const raw: BotTaskEntry[] = []
    for (const bot of bots) {
      const bKey = botRefKey(bot)
      const report = reports.get(bKey)
      if (!report?.read) {
        continue
      }
      const hostLabel = hostLabels.get(bot.hostId) ?? null
      for (const item of report.read.items) {
        raw.push({
          key: `${bot.hostId}\0${item.uid}`,
          botKey: bKey,
          bot,
          hostLabel,
          item
        })
      }
    }
    return dedupeAndSortBotTasks(raw, now)
  }, [bots, hostLabels, reports, now])

  const loading = useMemo(
    () =>
      bots.length > 0 &&
      entries.length === 0 &&
      bots.some((bot) => {
        const r = reports.get(botRefKey(bot))
        return !r || (!r.landed && !r.failed && !r.offline)
      }),
    [bots, entries.length, reports]
  )

  const anyFailed = useMemo(
    () => bots.some((bot) => reports.get(botRefKey(bot))?.failed === true),
    [bots, reports]
  )

  const retryFailed = useCallback(() => {
    for (const report of reports.values()) {
      if (report.failed) {
        report.retry()
      }
    }
  }, [reports])

  const readers = useMemo(
    () => (
      <>
        {bots.map((bot) => (
          <BotItemsReader key={botRefKey(bot)} bot={bot} onReport={onReport} />
        ))}
      </>
    ),
    [bots, onReport]
  )

  return {
    bots,
    hostLabels,
    machines,
    multiMachine: machines.length > 1,
    entries,
    loading,
    anyFailed,
    retryFailed,
    readers
  }
}
