import type React from 'react'
import { useId } from 'react'
import { Check, CircleAlert, Clock3, Loader2 } from 'lucide-react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { cn } from '@/lib/class-names'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { isRemoteServerCurrentButOlderThanClient } from '../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
import {
  getRemoteServerUpdateEntryLabel,
  getRemoteServerUpdatePhaseLabel
} from '../runtime-environments/updates/RemoteServerUpdateStatus'
import {
  getRemoteServerEntryHelp,
  getRemoteServerVersionDescription
} from '../runtime-environments/updates/remote-server-update-entry-copy'
import { MiddleEllipsisLabel } from '../../new-workspace/run-target/MiddleEllipsisLabel'
import { RemoteServerManualUpdateLabel } from '../runtime-environments/updates/RemoteServerManualUpdateLabel'
import { ServerRestartButton } from './ServerRestartButton'
import {
  UPDATING_PHASES,
  getServerRestartQuestion,
  getSessionsMayDropLabel
} from './server-restart-copy'

function statusDotClass(entry: RemoteServerUpdateEntry): string {
  switch (entry.phase) {
    case 'available':
      return 'bg-theme-accent'
    case 'current':
      return isRemoteServerCurrentButOlderThanClient(entry)
        ? 'bg-muted-foreground'
        : 'bg-status-success'
    case 'manual':
      return 'bg-status-warning'
    case 'offline':
      return 'border border-muted-foreground'
    // These phases draw a spinner, check or alert icon instead of this dot; a staged download
    // waits for its own restart and reads as still downloading.
    case 'updated':
    case 'failed':
    case 'waiting':
    case 'checking':
    case 'checking-update':
    case 'downloading':
    case 'downloaded':
    case 'queued':
    case 'restarting':
      return 'bg-muted-foreground'
  }
}

function StatusGlyph({ entry }: { entry: RemoteServerUpdateEntry }): React.JSX.Element {
  if (entry.phase === 'checking' || UPDATING_PHASES.has(entry.phase)) {
    return <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
  }
  if (entry.phase === 'updated') {
    return <Check className="size-3.5 text-status-success" strokeWidth={2.5} />
  }
  if (entry.phase === 'waiting') {
    return <Clock3 className="size-3.5 text-muted-foreground" />
  }
  if (entry.phase === 'failed') {
    return <CircleAlert className="size-3.5 text-destructive" />
  }
  return <span className={cn('size-2 rounded-full', statusDotClass(entry))} />
}

// Intl formatter caches key on option identity, so this must be a module constant.
const PERCENT_FORMAT: Intl.NumberFormatOptions = { style: 'percent', maximumFractionDigits: 0 }

/** The right-hand status while a server needs no button; short so it never wraps at 256px. */
function statusText(
  entry: RemoteServerUpdateEntry,
  t: ReturnType<typeof useTranslate>,
  intlLocale: string
): string {
  if (entry.phase === 'downloading' && entry.progress !== null) {
    return uiNumberFormat(PERCENT_FORMAT, intlLocale).format(Math.round(entry.progress) / 100)
  }
  // Preparing a download is still checking, as far as the row needs to say.
  if (entry.phase === 'checking-update') {
    return getRemoteServerUpdatePhaseLabel('checking', t)
  }
  // The check mark and new version already say it.
  return entry.phase === 'updated' ? '' : getRemoteServerUpdateEntryLabel(entry, t)
}

export function RemoteServerAboutRow({
  entry,
  armed,
  disabled,
  onArm,
  onDisarm,
  onConfirm
}: {
  entry: RemoteServerUpdateEntry
  armed: boolean
  /** Updates can't start right now (one is running, or the list's fresh check isn't in). */
  disabled: boolean
  onArm: () => void
  onDisarm: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const errorId = useId()
  const waiting = entry.phase === 'waiting'
  const failed = entry.phase === 'failed' || waiting
  const help = getRemoteServerEntryHelp(entry, t)
  const actionHelp = failed || (entry.phase === 'available' && entry.managedOverSsh) ? help : null
  const version = getRemoteServerVersionDescription(entry, t)
  // Manual and restarting help are long sentences; the status on the right already says it.
  const sub =
    help && entry.phase !== 'manual' && entry.phase !== 'restarting' && !actionHelp
      ? `${version} · ${help}`
      : version
  const progress =
    entry.phase === 'downloading' && entry.progress !== null
      ? Math.max(0, Math.min(100, Math.round(entry.progress)))
      : null
  const status = statusText(entry, t, intlLocale)

  let subtitle: React.ReactNode
  if (armed) {
    subtitle = (
      // Wraps rather than truncates, so a longer translation of the warning is never cut.
      <div className="break-words text-settings-detail text-status-warning-text">
        {getSessionsMayDropLabel(t)}
      </div>
    )
  } else if (failed) {
    // What it still runs and why it failed, on one line; the full error is in the tooltip and the
    // Retry button's description.
    const failedLine = [
      entry.currentVersion ? `v${entry.currentVersion}` : null,
      help ?? t('settings.about.servers.failed', 'Failed')
    ]
      .filter(Boolean)
      .join(' · ')
    subtitle = (
      <div
        title={help ?? failedLine}
        className={cn(
          'truncate text-settings-detail',
          waiting ? 'text-muted-foreground' : 'text-destructive'
        )}
      >
        {failedLine}
      </div>
    )
  } else {
    subtitle = (
      <div title={sub} className="truncate text-settings-detail text-muted-foreground">
        {sub}
      </div>
    )
  }

  return (
    // On narrow cards the longer confirmation goes below its warning, leaving room for the host name.
    <div
      data-settings-row=""
      className="relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3"
    >
      <span
        aria-hidden
        className="col-start-1 row-start-1 row-end-3 grid size-3.5 place-items-center"
      >
        <StatusGlyph entry={entry} />
      </span>
      {/* Shortened in the middle so hosts sharing a long prefix stay distinguishable. */}
      <div
        title={entry.name}
        className={cn(
          'col-start-2 row-start-1 flex min-w-0 text-sm',
          entry.updateAnyway && '@max-xs/about-servers:col-end-4'
        )}
      >
        {/* Assistive tech reads the full host; the shortened one is visual only. */}
        <span className="sr-only">{entry.name}</span>
        <span aria-hidden className="flex min-w-0 flex-1">
          <MiddleEllipsisLabel text={entry.name} />
        </span>
      </div>
      <div className="col-start-2 row-start-2 min-w-0 @max-xs/about-servers:col-end-4">
        {subtitle}
      </div>
      {actionHelp ? (
        <span
          id={errorId}
          className={
            failed
              ? 'sr-only'
              : 'col-start-2 col-end-4 row-start-3 wrap-anywhere text-settings-detail text-muted-foreground'
          }
        >
          {actionHelp}
        </span>
      ) : null}
      <div
        className={cn(
          'col-start-3 row-start-1 row-end-3 flex justify-end',
          entry.updateAnyway
            ? '@max-xs/about-servers:col-start-2 @max-xs/about-servers:col-end-4 @max-xs/about-servers:row-start-4 @max-xs/about-servers:row-end-5 @max-xs/about-servers:mt-2'
            : '@max-xs/about-servers:row-end-2'
        )}
      >
        {entry.phase === 'available' || failed ? (
          <ServerRestartButton
            label={
              failed
                ? t('auto.components.settings.RemoteServerUpdateDialog.retry', 'Retry')
                : entry.updateAnyway
                  ? t('auto.components.settings.managedServers.row.updateAnyway', 'Update anyway')
                  : t('settings.about.action.update', 'Update')
            }
            armedLabel={t('settings.about.servers.restartOne', 'Restart?')}
            question={getServerRestartQuestion([entry], t)}
            armed={armed}
            disabled={disabled}
            confirmBlocked={disabled}
            target={entry.name}
            restingName={
              failed
                ? t('settings.about.servers.retryOne', 'Retry {{name}}', { name: entry.name })
                : entry.updateAnyway
                  ? // The visible label plus the server, so every language keeps the label in the name.
                    `${t('auto.components.settings.managedServers.row.updateAnyway', 'Update anyway')} ${entry.name}`
                  : t('settings.about.servers.updateOne', 'Update {{name}}', { name: entry.name })
            }
            describedBy={actionHelp ? errorId : undefined}
            onArm={onArm}
            onDisarm={onDisarm}
            onConfirm={onConfirm}
          />
        ) : entry.phase === 'manual' ? (
          <span className="shrink-0 text-settings-detail">
            <RemoteServerManualUpdateLabel entry={entry} />
          </span>
        ) : status ? (
          <span className="shrink-0 whitespace-nowrap text-settings-detail text-muted-foreground tabular-nums">
            {status}
          </span>
        ) : null}
      </div>
      {progress !== null ? (
        // Rides the row's bottom edge under the text column, so the row never changes height.
        <div
          role="progressbar"
          aria-label={entry.name}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          className="absolute end-0 bottom-0 start-[calc(0.875rem+0.75rem)] h-0.5 overflow-hidden rounded-full bg-border"
        >
          <div
            className="h-full bg-theme-accent transition-[width] duration-300 motion-reduce:transition-none"
            style={{ width: `${progress}%` }}
          />
        </div>
      ) : null}
    </div>
  )
}
