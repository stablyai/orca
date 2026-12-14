import React, { useEffect, useState } from 'react'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { HostPtyHealth } from '../../../../../../shared/diagnostics/process-stats-types'
import {
  readPtyHeadroom,
  type PtyHeadroomState
} from '../../../../../../shared/diagnostics/pty-headroom'
import type { RuntimeHostResourceSample } from '../workspace-attribution/resource-usage-merge-types'

const VALUE_TONE_CLS: Record<PtyHeadroomState, string> = {
  ok: 'text-foreground',
  warning: 'text-status-warning-text',
  critical: 'text-destructive',
  unknown: 'text-muted-foreground'
}

const BAR_FILL_CLS: Record<PtyHeadroomState, string> = {
  ok: 'bg-foreground/45',
  warning: 'bg-status-warning',
  critical: 'bg-destructive',
  unknown: 'bg-foreground/45'
}

const DOT_CLS: Record<PtyHeadroomState, string> = {
  ok: '',
  warning: 'bg-status-warning',
  critical: 'bg-destructive',
  unknown: ''
}

function stateLabel(state: PtyHeadroomState, t: Translate): string | null {
  if (state === 'warning') {
    return t('resourceManager.ptyStateWarning', 'Low headroom')
  }
  if (state === 'critical') {
    return t('resourceManager.ptyStateCritical', 'Nearly exhausted')
  }
  return null
}

/** One polite region for the whole summary: state labels only, never per-poll counts. */
function PtyHeadroomStatus({ message }: { message: string }): React.JSX.Element {
  const [primed, setPrimed] = useState(false)
  useEffect(() => {
    // Why: a sample can land before Chromium registers the empty region; prime late so a freshly opened panel stays silent.
    let timeout: number | undefined
    const frame = requestAnimationFrame(() => {
      timeout = window.setTimeout(() => setPrimed(true), 150)
    })
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timeout)
    }
  }, [])
  return (
    <span role="status" className="sr-only">
      {primed ? message : ''}
    </span>
  )
}

function PtyHostRow({
  host,
  t
}: {
  host: RuntimeHostResourceSample
  t: Translate
}): React.JSX.Element {
  const headroom = readPtyHeadroom(host.pty)
  const known = headroom.state !== 'unknown'
  const label = stateLabel(headroom.state, t)
  const owned = host.pty?.orcaOwned
  return (
    <div className="mt-1 flex items-baseline gap-2 text-2xs tabular-nums">
      <span className="min-w-0 flex-1 truncate text-muted-foreground" title={host.hostLabel}>
        {host.hostLabel}
      </span>
      <span
        className={cn(
          'flex shrink-0 items-baseline gap-1 whitespace-nowrap',
          VALUE_TONE_CLS[headroom.state]
        )}
      >
        {label && (
          <>
            <span
              className={cn('size-1.5 shrink-0 self-center rounded-full', DOT_CLS[headroom.state])}
              aria-hidden
            />
            {label}
            <span aria-hidden>·</span>
          </>
        )}
        {known
          ? t('resourceManager.ptyHostLine', '{{free}} free of {{limit}} · Orca owns {{owned}}', {
              free: headroom.free,
              limit: host.pty?.limit,
              owned
            })
          : typeof owned === 'number'
            ? t('resourceManager.ptyHostUnknownOwned', 'PTY slots unknown · Orca owns {{owned}}', {
                owned
              })
            : t('resourceManager.ptyHostUnknown', 'PTY slots unknown')}
      </span>
    </div>
  )
}

/** Host PTY capacity under the memory summary: local slots first, then one line per paired server. */
export function renderResourcePtySummary(
  {
    local,
    hosts
  }: {
    local: HostPtyHealth | undefined
    hosts: readonly RuntimeHostResourceSample[]
  },
  t: Translate = translate
): React.JSX.Element | null {
  if (!local && hosts.length === 0) {
    return null
  }
  const headroom = readPtyHeadroom(local)
  const known = headroom.state !== 'unknown'
  const label = stateLabel(headroom.state, t)
  const usedPercent =
    known && local && local.limit !== null && local.used !== null
      ? Math.min(100, Math.max(0, (local.used / local.limit) * 100))
      : 0
  const warningLabels = label ? [label] : []
  for (const host of hosts) {
    const hostStateLabel = stateLabel(readPtyHeadroom(host.pty).state, t)
    if (hostStateLabel) {
      warningLabels.push(`${host.hostLabel}: ${hostStateLabel}`)
    }
  }
  return (
    <div className="shrink-0 border-b border-border px-3 py-2.5 text-xs tabular-nums">
      <PtyHeadroomStatus message={warningLabels.join(' · ')} />
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <span className="min-w-0 font-medium text-foreground wrap-anywhere">
          {t('resourceManager.ptySlots', 'PTY slots')}
        </span>
        <span className="ml-auto shrink-0 whitespace-nowrap text-muted-foreground">
          {known && local ? (
            <span className={VALUE_TONE_CLS[headroom.state]}>
              {local.used} / {local.limit}
            </span>
          ) : (
            t('resourceManager.ptySlotsUnknown', 'unknown')
          )}
        </span>
        {known && local && (
          <span className="sr-only">
            {t(
              'resourceManager.ptySlotsOfCapacity',
              '{{used}} of {{limit}} system PTY slots in use, {{free}} free, Orca owns {{owned}}',
              { used: local.used, limit: local.limit, free: headroom.free, owned: local.orcaOwned }
            )}
          </span>
        )}
      </div>
      {known && (
        <div className="mt-2 flex h-1 overflow-hidden rounded-sm bg-foreground/[0.08]" aria-hidden>
          <span
            className={cn('h-full', BAR_FILL_CLS[headroom.state])}
            style={{ width: `${usedPercent}%` }}
          />
        </div>
      )}
      {local && (
        <div className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5 text-2xs text-muted-foreground">
          {label && (
            <span className={cn('flex items-baseline gap-1', VALUE_TONE_CLS[headroom.state])}>
              <span
                className={cn(
                  'size-1.5 shrink-0 self-center rounded-full',
                  DOT_CLS[headroom.state]
                )}
                aria-hidden
              />
              {label}
              <span aria-hidden>·</span>
            </span>
          )}
          <span>
            {known
              ? t('resourceManager.ptyHeadroomLine', '{{free}} free · Orca owns {{owned}}', {
                  free: headroom.free,
                  owned: local.orcaOwned
                })
              : t('resourceManager.ptyOwnedLine', 'Orca owns {{owned}}', {
                  owned: local.orcaOwned
                })}
          </span>
        </div>
      )}
      {hosts.map((host) => (
        <PtyHostRow key={host.hostId} host={host} t={t} />
      ))}
    </div>
  )
}
