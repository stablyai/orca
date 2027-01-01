// Ended and archived one-time bot waits in the Activity sidebar: bulk cleanup action plus a
// history-limited collapsible archive list so live work stays fast and uncluttered.
import { useState, type RefObject } from 'react'
import { Archive, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import type { OnceWaitArchiveReason } from '#shared/automations/automation-definition'
import type { BotAutomationRow } from '#shared/bots/automations/bot-automation-rows'
import {
  capActivityHistoryRows,
  resolveActivitySidebarHistoryLimit
} from '#shared/settings/activity-history-limit'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { BotPanelRow } from '../panel/BotPanelRow'
import { ranText } from './bot-upcoming-copy'
import { useBotWaitBulkArchive } from './use-bot-wait-bulk-archive'

const selectActivityHistoryLimit = (settings: GlobalSettings | null): number =>
  resolveActivitySidebarHistoryLimit(settings?.activitySidebarHistoryLimit)

function archiveReasonLabel(
  reason: OnceWaitArchiveReason | undefined,
  t: ReturnType<typeof useTranslate>
): string {
  switch (reason ?? 'finished') {
    case 'expired':
      return t('bots.waits.reasonExpired', 'Expired')
    case 'cancelled':
      return t('bots.waits.reasonCancelled', 'Cancelled')
    case 'finished':
      return t('bots.waits.reasonFinished', 'Finished')
  }
}

function HistoricalWaitRow({
  row,
  now,
  archived
}: {
  row: BotAutomationRow
  now: number
  archived: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { automation } = row
  const reason = archiveReasonLabel(row.archivedReason, t)
  const at = row.archivedAt ?? row.lastRun?.at ?? automation.updatedAt
  const detail = at ? `${reason} · ${ranText(at, now)}` : reason
  return (
    <BotPanelRow
      rowKey={`${archived ? 'archived-wait' : 'ended-wait'}:${row.key}`}
      icon={<Archive aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
      title={automation.name}
      state={reason}
      dimmed
      card={{
        state: { kind: 'note', label: detail },
        facts: []
      }}
    />
  )
}

export function BotArchivedWaitsSection({
  bot,
  endedWaits,
  archivedWaits,
  offline,
  readOnly,
  now,
  onRefreshActivity,
  sectionRef,
  panelFallback
}: {
  bot: Bot
  endedWaits: readonly BotAutomationRow[]
  archivedWaits: readonly BotAutomationRow[]
  offline: boolean
  readOnly: boolean
  now: number
  onRefreshActivity: () => void
  sectionRef: RefObject<HTMLElement | null>
  panelFallback: RefObject<HTMLDivElement | null>
}): React.JSX.Element | null {
  const t = useTranslate()
  const historyLimit = useAppStoreKey('settings', selectActivityHistoryLimit)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [endedExtra, setEndedExtra] = useState(0)
  const [archivedExtra, setArchivedExtra] = useState(0)
  const { archiving, archiveEnded } = useBotWaitBulkArchive({
    bot,
    endedWaits,
    offline,
    readOnly,
    refresh: onRefreshActivity,
    sectionRef,
    panelFallback
  })

  if (endedWaits.length === 0 && archivedWaits.length === 0) {
    return null
  }

  const endedCapped = capActivityHistoryRows(endedWaits, historyLimit, endedExtra)
  const archivedCapped = capActivityHistoryRows(archivedWaits, historyLimit, archivedExtra)

  return (
    <div className="mt-1 flex flex-col gap-0.5">
      {endedWaits.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          {!readOnly ? (
            <div className="flex items-center justify-between gap-2 px-2 py-0.5">
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {t('bots.waits.endedCount', '{{count}} ended waits', {
                  count: endedWaits.length,
                  defaultValue_one: '{{count}} ended wait'
                })}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="h-6 shrink-0"
                disabled={offline || archiving}
                onClick={archiveEnded}
              >
                <Archive className="size-3" />
                <span>
                  {archiving
                    ? t('bots.waits.archivingEnded', 'Archiving…')
                    : t('bots.waits.archiveEndedAction', 'Archive ended waits')}
                </span>
              </Button>
            </div>
          ) : null}
          {endedCapped.visible.map((row) => (
            <HistoricalWaitRow key={row.key} row={row} now={now} archived={false} />
          ))}
          {endedCapped.hiddenCount > 0 ? (
            <button
              type="button"
              className="flex min-h-7 w-full items-center justify-between gap-2 rounded-sm pr-2 pl-8 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              onClick={() => setEndedExtra((extra) => extra + historyLimit)}
            >
              <span className="min-w-0 truncate">
                {t('bots.waits.showMoreEnded', 'Show {{count}} more ended', {
                  count: Math.min(historyLimit, endedCapped.hiddenCount)
                })}
              </span>
              <span className="shrink-0 tabular-nums">
                {t('bots.waits.historyShownOfTotal', '{{shown}} / {{total}}', {
                  shown: endedCapped.visible.length,
                  total: endedCapped.totalCount
                })}
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      {archivedWaits.length > 0 ? (
        <div className="flex flex-col">
          <button
            type="button"
            aria-expanded={archivedOpen}
            className="flex min-h-7 w-full items-center gap-1.5 rounded-sm px-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            onClick={() => setArchivedOpen((open) => !open)}
          >
            <Archive aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {t('bots.waits.archivedToggle', 'Archived waits ({{count}})', {
                count: archivedWaits.length
              })}
            </span>
            <ChevronRight
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 motion-safe:transition-transform',
                archivedOpen && 'rotate-90'
              )}
            />
          </button>
          <Collapse open={archivedOpen}>
            <div className="flex flex-col pt-0.5">
              {archivedCapped.visible.map((row) => (
                <HistoricalWaitRow key={row.key} row={row} now={now} archived />
              ))}
              {archivedCapped.hiddenCount > 0 ? (
                <button
                  type="button"
                  className="flex min-h-7 w-full items-center justify-between gap-2 rounded-sm pr-2 pl-8 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => setArchivedExtra((extra) => extra + historyLimit)}
                >
                  <span className="min-w-0 truncate">
                    {t('bots.waits.showMoreArchived', 'Show {{count}} more archived', {
                      count: Math.min(historyLimit, archivedCapped.hiddenCount)
                    })}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {t('bots.waits.historyShownOfTotal', '{{shown}} / {{total}}', {
                      shown: archivedCapped.visible.length,
                      total: archivedCapped.totalCount
                    })}
                  </span>
                </button>
              ) : null}
              {archivedExtra > 0 ? (
                <button
                  type="button"
                  className="flex min-h-7 w-full items-center rounded-sm pr-2 pl-8 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => setArchivedExtra(0)}
                >
                  {t('bots.waits.showFewerArchived', 'Show fewer')}
                </button>
              ) : null}
            </div>
          </Collapse>
        </div>
      ) : null}
    </div>
  )
}
