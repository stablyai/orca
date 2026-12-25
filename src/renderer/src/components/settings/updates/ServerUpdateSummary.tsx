import type React from 'react'
import { Fragment } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getRemoteServerNewerThanClientVersion,
  isRemoteServerCurrentButOlderThanClient
} from '../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
import {
  isRemoteServerBatchUpdatable,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { getSessionsMayDropLabel } from './server-restart-copy'

type SummaryPart = { id: string; text: string; count: number; destructive?: boolean }

const PART_DOT: Record<string, string> = {
  failed: 'bg-destructive',
  deferred: 'bg-status-warning',
  available: 'bg-theme-accent',
  older: 'bg-status-warning',
  manual: 'bg-status-warning',
  offline: 'border border-muted-foreground',
  current: 'bg-status-success',
  newer: 'bg-status-success',
  updating: 'bg-theme-accent',
  total: 'bg-muted-foreground'
}

export type ServerCounts = {
  total: number
  eligible: RemoteServerUpdateEntry[]
  available: number
  deferred: number
  failed: number
  older: number
  current: number
  newer: number
  manual: number
  offline: number
  updating: number
  checking: number
}

/** Single-pass tally for paired server update entries. */
export function countServerUpdates(entries: RemoteServerUpdateEntry[]): ServerCounts {
  const c: ServerCounts = {
    total: entries.length,
    eligible: [],
    available: 0,
    deferred: 0,
    failed: 0,
    older: 0,
    current: 0,
    newer: 0,
    manual: 0,
    offline: 0,
    updating: 0,
    checking: 0
  }
  for (const e of entries) {
    const batch = isRemoteServerBatchUpdatable(e)
    if (batch) {
      c.eligible.push(e)
    }
    switch (e.phase) {
      case 'queued':
      case 'checking-update':
      case 'downloading':
      case 'downloaded':
      case 'restarting':
        c.updating += 1
        break
      case 'checking':
        c.checking += 1
        break
      case 'failed':
        c.failed += 1
        break
      case 'available':
        if (batch && !(e.managedOverSsh && e.error)) {
          c.available += 1
        } else if (batch || e.updateAnyway?.legacyChatHandoff) {
          c.deferred += 1
        }
        break
      case 'current':
      case 'updated':
        if (getRemoteServerNewerThanClientVersion(e)) {
          c.newer += 1
        } else if (isRemoteServerCurrentButOlderThanClient(e)) {
          c.older += 1
        } else {
          c.current += 1
        }
        break
      case 'manual':
        c.manual += 1
        break
      case 'offline':
        c.offline += 1
        break
    }
  }
  return c
}

function serverSummaryParts(
  c: ServerCounts,
  leadKey: string | undefined,
  t: Translate
): SummaryPart[] {
  const { available, deferred, failed, newer, older, current, manual, offline } = c
  const parts: SummaryPart[] = [
    // First, so the narrow summary never folds a failure into "N other".
    {
      id: 'failed',
      count: failed,
      destructive: true,
      text: t('settings.about.servers.failedCount', '{{value0}} failed', { value0: failed })
    },
    {
      id: 'deferred',
      count: deferred,
      text: t('statusBar.attention.wslUpdatesDeferred', '{{count}} updates deferred', {
        count: deferred,
        defaultValue_one: '{{count}} update deferred'
      })
    },
    {
      id: 'available',
      count: available,
      text: t('settings.about.servers.readyCount', '{{value0}} ready', {
        value0: available
      })
    },
    {
      id: 'older',
      count: older,
      text: t(
        'auto.components.settings.GeneralRemoteServerUpdates.olderCount',
        '{{value0}} older than this app',
        { value0: older }
      )
    },
    {
      id: 'manual',
      count: manual,
      text: t(
        'auto.components.settings.GeneralRemoteServerUpdates.manualNeedsUpdate',
        '{{count}} need a manual update',
        {
          count: manual,
          defaultValue_one: '{{count}} needs a manual update'
        }
      )
    },
    {
      id: 'offline',
      count: offline,
      text: t(
        'auto.components.settings.GeneralRemoteServerUpdates.offlineCount',
        '{{value0}} offline',
        { value0: offline }
      )
    },
    {
      id: 'current',
      count: current,
      text: t(
        'auto.components.settings.GeneralRemoteServerUpdates.currentCount',
        '{{value0}} up to date',
        { value0: current }
      )
    },
    {
      id: 'newer',
      count: newer,
      text: t(
        'auto.components.settings.GeneralRemoteServerUpdates.newerCount',
        '{{value0}} newer than this app',
        { value0: newer }
      )
    }
  ].filter((part) => part.count > 0)
  if (parts.length > 1 && leadKey) {
    const skip =
      leadKey === 'readyAndFailed' ? new Set(['available', 'failed']) : new Set([leadKey])
    const secondary = parts.filter((part) => !skip.has(part.id))
    if (secondary.length > 0) {
      return secondary
    }
  }
  if (parts.length > 0) {
    return parts
  }
  return [
    {
      id: 'total',
      count: c.total,
      text:
        c.total === 1
          ? t(
              'auto.components.settings.GeneralRemoteServerUpdates.serverCountOne',
              '1 paired server'
            )
          : t(
              'auto.components.settings.GeneralRemoteServerUpdates.serverCount',
              '{{value0}} paired servers',
              { value0: c.total }
            )
    }
  ]
}

function SummaryText({
  part,
  className
}: {
  part: SummaryPart
  className?: string
}): React.JSX.Element {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)}>
      <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', PART_DOT[part.id])} />
      <span className={cn('truncate', part.destructive && 'text-destructive')}>{part.text}</span>
    </span>
  )
}

/** All counts; when narrow, the first count plus the rest folded into "N other" so none disappear. */
function ServerSummary({ parts }: { parts: SummaryPart[] }): React.JSX.Element {
  const t = useTranslate()
  const [first, ...rest] = parts
  const other = rest.reduce((total, part) => total + part.count, 0)
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
      <SummaryText part={first} />
      {rest.map((part) => (
        <Fragment key={part.id}>
          <span aria-hidden className="shrink-0 opacity-60 @max-xs/about-row:hidden">
            ·
          </span>
          <SummaryText part={part} className="@max-xs/about-row:hidden" />
        </Fragment>
      ))}
      {rest.length > 0 ? (
        <>
          <span aria-hidden className="hidden shrink-0 opacity-60 @max-xs/about-row:inline">
            ·
          </span>
          <span className="hidden shrink-0 whitespace-nowrap @max-xs/about-row:inline">
            {t('settings.about.servers.otherCount', '{{value0}} other', {
              value0: other
            })}
          </span>
        </>
      ) : null}
    </span>
  )
}

/** The Servers subtitle: the restart warning while Update all is armed, progress while updates run, else counts. */
export function ServerUpdateSummary({
  counts,
  leadKey,
  armed
}: {
  counts: ServerCounts
  leadKey?: string
  armed: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (armed) {
    // Wraps inside the summary's one-line slot, so a longer translation is never cut.
    return (
      <span className="whitespace-normal break-words text-status-warning-text">
        {getSessionsMayDropLabel(t)}
      </span>
    )
  }
  if (counts.updating > 0) {
    const parts: SummaryPart[] = [
      {
        id: 'updating',
        count: counts.updating,
        text: t('settings.about.servers.updatingCount', '{{value0}} updating', {
          value0: counts.updating
        })
      },
      ...(counts.failed > 0
        ? [
            {
              id: 'failed',
              count: counts.failed,
              destructive: true,
              text: t('settings.about.servers.failedCount', '{{value0}} failed', {
                value0: counts.failed
              })
            }
          ]
        : [])
    ]
    return <ServerSummary parts={parts} />
  }
  return <ServerSummary parts={serverSummaryParts(counts, leadKey, t)} />
}
