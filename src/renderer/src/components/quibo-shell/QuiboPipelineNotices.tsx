import type React from 'react'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import type { QuiboPipelineRow } from './quibo-pipeline-rows'
import { formatComputerName } from './QuiboTopBar'

/** Board lists every ticket; Runs only those an agent holds now. */
export type QuiboPipelineListKind = 'board' | 'runs'

function FactoryNotice({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role="status"
      className="rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs"
    >
      <div className="font-medium">{title}</div>
      <div className="mt-0.5 text-muted-foreground">{children}</div>
    </div>
  )
}

export function QuiboFactoryOfflineNotice({
  entry,
  hint
}: {
  entry: QuiboPipelineComputer
  hint: string
}): React.JSX.Element {
  const t = useTranslate()
  const computer = formatComputerName(entry.name)
  return (
    <FactoryNotice
      title={
        entry.computer.connection === 'connected'
          ? t('quibo.shell.factory.engineOffline', 'Engine offline on {{computer}}', { computer })
          : t('quibo.shell.couldNotReach', 'Could not reach {{computer}}', { computer })
      }
    >
      {entry.error ? `${entry.error} ` : null}
      {hint}
    </FactoryNotice>
  )
}

/** What is missing from the list, by computer: nothing here reads as "none". */
export function QuiboPipelineNotices({
  kind,
  computers,
  unknown
}: {
  kind: QuiboPipelineListKind
  computers: readonly QuiboPipelineComputer[]
  /** Tickets with a status this version has no phase for. */
  unknown: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {computers.map((entry) => {
        const id = entry.computer.id
        const computer = formatComputerName(entry.name)
        const unread = entry.snapshot?.unread
        if (entry.state === 'offline') {
          return (
            <QuiboFactoryOfflineNotice
              key={id}
              entry={entry}
              hint={t('quibo.shell.factory.engineOfflineHint', 'Its tickets are not shown.')}
            />
          )
        }
        if (unread?.includes('tickets')) {
          return (
            <FactoryNotice
              key={id}
              title={t('quibo.shell.drawer.unread', 'Could not read tickets from {{computers}}', {
                computers: computer
              })}
            >
              {t(
                'quibo.shell.factory.unreadHint',
                'They are not shown. Press Refresh to try again.'
              )}
            </FactoryNotice>
          )
        }
        if (kind === 'runs' && unread?.includes('claims')) {
          return (
            <FactoryNotice
              key={id}
              title={t(
                'quibo.shell.factory.runsUnread',
                'Could not read which tickets agents hold on {{computer}}',
                { computer }
              )}
            >
              {t(
                'quibo.shell.factory.runsUnreadHint',
                'Its runs are not shown. Press Refresh to try again.'
              )}
            </FactoryNotice>
          )
        }
        if (kind === 'runs' && entry.snapshot && !unread) {
          return (
            <FactoryNotice
              key={id}
              title={t(
                'quibo.shell.costs.computerNeedsUpdate',
                '{{computer}} needs a newer version',
                {
                  computer
                }
              )}
            >
              {t(
                'quibo.shell.factory.runsOlderHint',
                'Quibo on that computer cannot say whether its list of runs is complete. Update it to be sure.'
              )}
            </FactoryNotice>
          )
        }
        return null
      })}
      {unknown > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.factory.unknownStatus',
            '{{count}} tickets have a status this version does not know, so they are not shown.',
            {
              count: unknown,
              defaultValue_one:
                '{{count}} ticket has a status this version does not know, so it is not shown.'
            }
          )}
        </p>
      ) : null}
    </>
  )
}

function readsAll(kind: QuiboPipelineListKind, { state, snapshot }: QuiboPipelineComputer) {
  const unread = snapshot?.unread
  return (
    state === 'ready' &&
    !unread?.includes('tickets') &&
    (kind === 'board' || (unread !== undefined && !unread.includes('claims')))
  )
}

/** In place of the table when it has no rows. */
export function QuiboPipelineEmpty({
  kind,
  computers,
  rows,
  runs,
  unknown,
  organisation,
  onClearFilters
}: {
  kind: QuiboPipelineListKind
  computers: readonly QuiboPipelineComputer[]
  /** Every row of this list before its filters. */
  rows: readonly QuiboPipelineRow[]
  runs: readonly QuiboPipelineRow[]
  unknown: number
  organisation: string
  onClearFilters: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (rows.length > 0) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {t('quibo.shell.factory.noMatches', 'No tickets match these filters')}
        <Button variant="ghost" size="xs" onClick={onClearFilters}>
          {t('quibo.shell.factory.clearFilters', 'Clear filters')}
        </Button>
      </div>
    )
  }
  if (computers.some((entry) => entry.state === 'loading')) {
    return <DelayedLoadingStatus label={t('quibo.shell.factory.loading', 'Loading tickets…')} />
  }
  if (unknown > 0 || !computers.some((entry) => readsAll(kind, entry))) {
    return null
  }
  const shown = new Set(runs.map(({ ticketId }) => ticketId))
  const unlisted = computers.some(({ snapshot }) =>
    snapshot?.claims.some(({ ticketId }) => !shown.has(ticketId))
  )
  if (kind === 'runs' && unlisted) {
    return (
      <p className="text-xs text-muted-foreground">
        {t(
          'quibo.shell.factory.runsUnlisted',
          'Agents hold tickets that the engine does not list.'
        )}
      </p>
    )
  }
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1 text-center">
      <div className="text-sm font-medium">
        {kind === 'runs'
          ? t('quibo.shell.factory.runsEmpty', 'No agent holds a ticket in {{organisation}}', {
              organisation
            })
          : t('quibo.shell.factory.empty', 'No tickets in {{organisation}}', { organisation })}
      </div>
      <div className="max-w-md text-xs text-muted-foreground">
        {kind === 'runs'
          ? t(
              'quibo.shell.factory.runsEmptyHint',
              'A ticket appears here while an agent of the engine holds it. Other sessions are in Agents.'
            )
          : t(
              'quibo.shell.factory.emptyHint',
              'Tickets appear here once this organisation’s engine has them.'
            )}
      </div>
    </div>
  )
}
