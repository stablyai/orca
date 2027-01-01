// One-click bulk archive controller for ended one-time bot waits with duplicate-click, unmount,
// and keyboard focus recovery guards.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { BotAutomationRow } from '#shared/bots/automations/bot-automation-rows'
import { errorMessage } from '#shared/errors/error-message'
import { archiveEndedWaitsOnRuntime } from './bot-wait-bulk-archive'

function restoreFocusAfterBulkArchive(
  sectionRef: RefObject<HTMLElement | null>,
  fallbackRef: RefObject<HTMLDivElement | null>
): void {
  requestAnimationFrame(() => {
    const active = document.activeElement
    if (active && active !== document.body && active.isConnected) {
      return
    }
    const nextRowButton = sectionRef.current?.querySelector<HTMLElement>(
      '[data-bot-panel-row] button:not([disabled]), button:not([disabled])'
    )
    ;(nextRowButton ?? fallbackRef.current)?.focus({ preventScroll: true })
  })
}

export function useBotWaitBulkArchive({
  bot,
  endedWaits,
  offline,
  readOnly,
  refresh,
  sectionRef,
  panelFallback
}: {
  bot: Bot
  endedWaits: readonly BotAutomationRow[]
  offline: boolean
  readOnly: boolean
  refresh: () => void
  sectionRef: RefObject<HTMLElement | null>
  panelFallback: RefObject<HTMLDivElement | null>
}): {
  archiving: boolean
  archiveEnded: () => void
} {
  const t = useTranslate()
  const [archiving, setArchiving] = useState(false)
  const inFlightRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const archiveEnded = useCallback(() => {
    if (offline || readOnly || inFlightRef.current || endedWaits.length === 0) {
      return
    }
    inFlightRef.current = true
    setArchiving(true)
    const targets = endedWaits.map((row) => ({
      hostId: bot.hostId,
      botId: bot.id,
      automationId: row.automation.id
    }))
    void archiveEndedWaitsOnRuntime(targets)
      .then((summary) => {
        if (!mountedRef.current) {
          return
        }
        if (summary.archivedCount > 0) {
          refresh()
          restoreFocusAfterBulkArchive(sectionRef, panelFallback)
          toast.success(
            t('bots.waits.archiveEndedSuccess', 'Archived {{count}} ended waits', {
              count: summary.archivedCount,
              defaultValue_one: 'Archived {{count}} ended wait'
            })
          )
        }
        if (summary.unsupportedHostIds.length > 0) {
          toast.warning(
            t(
              'bots.waits.archiveEndedUnsupportedHost',
              'Update this host’s Orca server to archive ended waits.'
            )
          )
        }
        if (summary.failedHosts.length > 0) {
          const failureDetail = summary.failedHosts.find((entry) => entry.error.length > 0)?.error
          toast.error(
            t('bots.waits.archiveEndedFailed', 'Couldn’t archive ended waits'),
            failureDetail ? { description: failureDetail } : undefined
          )
        }
      })
      .catch((error: unknown) => {
        if (!mountedRef.current) {
          return
        }
        toast.error(t('bots.waits.archiveEndedFailed', 'Couldn’t archive ended waits'), {
          description: errorMessage(error)
        })
      })
      .finally(() => {
        inFlightRef.current = false
        if (mountedRef.current) {
          setArchiving(false)
        }
      })
  }, [bot.hostId, bot.id, endedWaits, offline, readOnly, refresh, sectionRef, panelFallback, t])

  return { archiving, archiveEnded }
}
