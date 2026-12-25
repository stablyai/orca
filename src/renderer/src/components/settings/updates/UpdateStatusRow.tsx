import type React from 'react'
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '../../ui/button'
import { uiNumberFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import {
  getUpdateCheckClickOptions,
  getUpdateCheckHint
} from '@/app-shell/updates/update-check-click-options'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { cn } from '@/lib/class-names'
import { getReleaseNotesUrlForVersion } from '../../../../../shared/updater/release-channel'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { formatUpdateDelayDate } from './update-delay-copy'
import type { UpdateStatusLine, UpdateStatusRowModel } from './update-status-row-model'
import { UpdateStatusDetails } from './UpdateStatusDetails'
import {
  AppDownloadProgressBar,
  AppStatusBadge,
  SecondaryCheckIconButton,
  VersionText,
  splitVersion
} from './UpdateStatusIconBadge'
import { detailsText } from './update-status-details-text'
import { runUpdateCheck } from './run-update-check'
import { hasTranslatedUpdaterMessage } from '@/app-shell/updates/updater-message-copy'

// Intl formatter caches key on option identity, so this must be a module constant.
const PERCENT_FORMAT: Intl.NumberFormatOptions = { style: 'percent', maximumFractionDigits: 0 }

type UpdateStatusRowProps = {
  model: UpdateStatusRowModel
  status: UpdateStatus
  appVersion: string | null
  iconUrl: string
  onDownload: () => void
  onRestart: () => void
}

/** Full and narrow copy for one line; the narrow form shows when the card is under 20rem and never drops a version. */
type LineCopy = { full: string; narrow?: string; tone?: 'destructive' }

function lineCopy(line: UpdateStatusLine, t: Translate, intlLocale: string): LineCopy | null {
  const percent = (value: number): string =>
    uiNumberFormat(PERCENT_FORMAT, intlLocale).format(Math.round(value) / 100)
  switch (line.kind) {
    case 'none':
      return null
    case 'checking':
      return {
        full: t('settings.about.status.checkingHeadline', 'Checking for updates…'),
        narrow: t('settings.about.status.checking', 'Checking…')
      }
    case 'up-to-date':
      return {
        full: t('settings.about.status.orcaUpToDate', 'Orca is up to date'),
        narrow: t('settings.about.status.upToDate', 'Up to date')
      }
    case 'release-not-ready':
      return { full: t('updates.releaseNotReady.title', 'No update yet') }
    case 'held':
      return {
        full: t('settings.about.status.heldUntil', '{{version}} on hold until {{date}}', {
          version: line.version,
          date: formatUpdateDelayDate(line.availableAt, intlLocale)
        }),
        // Short enough to sit beside Notes on the 256px card; the full status stays readable to
        // screen readers.
        narrow: t('settings.about.status.heldNarrow', '{{version}} held · {{date}}', {
          version: line.version,
          date: formatUpdateDelayDate(line.availableAt, intlLocale, true)
        })
      }
    case 'held-ready':
    case 'available':
      return {
        full: t('settings.about.status.availableHeadline', 'Orca {{version}} is available', {
          version: line.version
        }),
        narrow: t('settings.about.status.available', '{{version}} available', {
          version: line.version
        })
      }
    case 'unsupported-system':
      return { full: t('settings.about.status.latestForMac', 'Latest for this Mac') }
    case 'downloading':
      return {
        full: t(
          'settings.about.status.downloadingHeadline',
          'Downloading Orca {{version}} · {{percent}}',
          { version: line.version, percent: percent(line.percent) }
        ),
        narrow: t('settings.about.status.downloadingPercent', 'Downloading {{percent}}', {
          percent: percent(line.percent)
        })
      }
    case 'ready':
      return {
        full: t('settings.about.status.readyHeadline', 'Orca {{version}} is ready to install', {
          version: line.version
        }),
        narrow: t('settings.about.status.ready', '{{version}} ready', { version: line.version })
      }
    case 'installing':
      return {
        full: t('settings.about.status.installing', 'Installing {{version}}…', {
          version: line.version
        })
      }
    case 'install-on-quit':
      return { full: t('settings.about.status.installOnQuit', 'Quit to install') }
    case 'install-blocked':
      return {
        full: t('settings.about.status.installBlocked', 'Install blocked'),
        // "Install blocked" plus its Details link would cut the status on the 256px card.
        narrow: t('settings.about.status.blocked', 'Blocked'),
        tone: 'destructive'
      }
    case 'failed':
      return {
        full:
          line.phase === 'update'
            ? t('settings.about.status.updateFailed', 'Update failed')
            : t('settings.about.status.checkFailed', 'Check failed'),
        narrow: t('settings.about.status.failed', 'Failed'),
        tone: 'destructive'
      }
  }
}

function releaseNotesUrl(status: UpdateStatus, version: string): string {
  const url = 'releaseUrl' in status ? status.releaseUrl : undefined
  return url ?? getReleaseNotesUrlForVersion(version)
}

function getRowVersionMeta(
  line: UpdateStatusLine,
  semver: string
): { versionDetail: string | null; downloadPercent: number | null } {
  const target =
    'version' in line && line.kind !== 'downloading' && line.kind !== 'installing'
      ? line.version
      : null
  const downloadPercent =
    line.kind === 'downloading' ? Math.max(0, Math.min(100, Math.round(line.percent))) : null
  return { versionDetail: target ? `${semver} → ${target}` : null, downloadPercent }
}

export function UpdateStatusRow({
  model,
  status,
  appVersion,
  iconUrl,
  onDownload,
  onRestart
}: UpdateStatusRowProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const copy = lineCopy(model.line, t, intlLocale)
  const details = detailsText(model, status, t)
  const showDetails = detailsOpen && details !== null
  const version = splitVersion(appVersion)
  const { versionDetail, downloadPercent } = getRowVersionMeta(model.line, version.semver)
  const hasAction =
    model.secondaryCheck || (model.action.kind !== 'none' && model.action.kind !== 'progress')
  // A Notes or Details link makes the status line too long beside the action on the 256px card,
  // so the line takes the full width under the action there.
  const wideStatus = Boolean(model.notesVersion) || details !== null || copy !== null
  const isDestructive = copy?.tone === 'destructive'

  return (
    <div className="@container/about-status relative">
      {/* 36px icon + 10px gap matches the 46px text rail of Workspaces below. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 py-1 @max-xs/about-status:gap-x-2">
        <div className="relative col-start-1 row-start-1 row-end-3 size-9 shrink-0">
          <img src={iconUrl} alt="" aria-hidden className="size-9 rounded-lg" />
          <AppStatusBadge line={model.line} />
        </div>
        <div
          title={copy ? copy.full : version.suffix ? (appVersion ?? undefined) : undefined}
          className={cn(
            'col-start-2 row-start-1 flex min-w-0 text-sm font-semibold',
            isDestructive && 'text-destructive',
            !hasAction && 'col-end-4'
          )}
        >
          <span role="status" className={copy ? 'min-w-0 truncate' : 'sr-only'}>
            {copy ? (
              <>
                <span className={cn(copy.narrow && '@max-xs/about-status:sr-only')}>
                  {copy.full}
                </span>
                {copy.narrow ? (
                  <span aria-hidden className="hidden @max-xs/about-status:inline">
                    {copy.narrow}
                  </span>
                ) : null}
              </>
            ) : null}
          </span>
          {copy ? null : (
            <VersionText
              lead={t('settings.general.about.version', 'Orca {{version}}', {
                version: version.semver
              })}
              suffix={version.suffix}
            />
          )}
        </div>
        <div
          className={cn(
            'col-start-2 row-start-2 min-w-0 self-start',
            !hasAction && 'col-end-4',
            wideStatus && '@max-xs/about-status:col-end-4'
          )}
        >
          <div
            className={cn(
              'flex min-w-0 items-center whitespace-nowrap text-settings-detail text-muted-foreground',
              isDestructive && 'text-destructive'
            )}
          >
            {copy ? (
              versionDetail ? (
                <span className="min-w-0 truncate">{versionDetail}</span>
              ) : (
                <VersionText lead={version.semver} suffix={version.suffix} />
              )
            ) : null}
            {copy || details ? (
              <>
                {model.notesVersion ? (
                  <span className="shrink-0">
                    <span aria-hidden className="px-1.5">
                      ·
                    </span>
                    <a
                      href={releaseNotesUrl(status, model.notesVersion)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={openAppHttpLinkFromAnchor}
                      className="hover:text-foreground hover:underline"
                    >
                      {t('settings.about.status.notes', 'Notes')}
                    </a>
                  </span>
                ) : null}
                {details ? (
                  <>
                    {copy ? (
                      <span aria-hidden className="px-1.5">
                        ·
                      </span>
                    ) : null}
                    <Button
                      type="button"
                      variant={isDestructive ? 'destructive-link' : 'link-muted'}
                      size="inlineInherit"
                      aria-expanded={showDetails}
                      onClick={() => setDetailsOpen((open) => !open)}
                    >
                      <span className="@max-xs/about-status:hidden">
                        {showDetails
                          ? t('settings.about.status.hideDetails', 'Hide details')
                          : t('settings.about.status.showDetails', 'Show details')}
                      </span>
                      <span className="hidden @max-xs/about-status:inline">
                        {showDetails
                          ? t('settings.about.status.hide', 'Hide')
                          : t('settings.about.status.details', 'Details')}
                      </span>
                    </Button>
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        </div>
        {hasAction ? (
          <div
            className={cn(
              'col-start-3 row-start-1 row-end-3 flex items-center gap-1.5',
              wideStatus && '@max-xs/about-status:row-end-2'
            )}
          >
            {model.secondaryCheck ? (
              <SecondaryCheckIconButton
                label={t('settings.about.action.checkForUpdates', 'Check for updates')}
                hint={getUpdateCheckHint()}
                disabled={model.secondaryCheck.disabled}
                onClick={(event) => runUpdateCheck(getUpdateCheckClickOptions(event))}
              />
            ) : null}
            <UpdateStatusAction model={model} onDownload={onDownload} onRestart={onRestart} />
          </div>
        ) : null}
      </div>
      <AppDownloadProgressBar percent={downloadPercent} label={copy?.full} />
      {showDetails ? (
        <UpdateStatusDetails
          text={details}
          // Translated copy is prose; an untranslated message (no code, or an unknown one that
          // falls back to the raw text) keeps monospace lines.
          prose={
            model.details !== 'message' ||
            (status.state === 'error' && hasTranslatedUpdaterMessage(status))
          }
        />
      ) : null}
    </div>
  )
}

function UpdateStatusAction({
  model,
  onDownload,
  onRestart
}: {
  model: UpdateStatusRowModel
  onDownload: () => void
  onRestart: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { kind, busy, disabled } = model.action
  const actionButton = (
    variant: 'outline' | 'theme-accent',
    label: React.ReactNode,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => void,
    extra?: { disabled?: boolean; title?: string; ariaDescription?: string }
  ) => (
    <Button
      type="button"
      variant={variant}
      size="sm"
      className="h-7"
      disabled={extra?.disabled}
      title={extra?.title}
      aria-description={extra?.ariaDescription}
      onClick={onClick}
    >
      {label}
    </Button>
  )
  switch (kind) {
    case 'none':
    case 'progress':
      return null
    case 'check':
    case 'retry-check':
      return actionButton(
        'outline',
        <span className="relative inline-grid place-items-center">
          <span className={busy ? 'opacity-0' : undefined}>
            {kind === 'check'
              ? t('settings.about.action.checkNow', 'Check Now')
              : t('settings.about.action.retry', 'Retry')}
          </span>
          {busy ? <Loader2 aria-hidden className="absolute animate-spin" /> : null}
        </span>,
        (event) => runUpdateCheck(getUpdateCheckClickOptions(event)),
        { disabled, title: disabled ? undefined : getUpdateCheckHint() }
      )
    case 'skip-delay': {
      const skipHint =
        model.line.kind === 'held'
          ? t(
              'settings.about.action.checkHeldNow',
              'Check for {{version}} now. Your delay setting stays the same.',
              { version: model.line.version }
            )
          : t(
              'settings.updateDelay.skipDelayOnceHint',
              'Check for this release now. Your delay setting stays the same.'
            )
      return actionButton(
        'outline',
        <>
          <span className="@max-xs/about-status:hidden">
            {t('settings.about.action.skipDelay', 'Skip delay')}
          </span>
          <span className="hidden @max-xs/about-status:inline">
            {t('settings.about.action.check', 'Check')}
          </span>
        </>,
        () => runUpdateCheck({ ignoreUpdateDelay: true }),
        {
          disabled,
          title: disabled ? undefined : skipHint,
          ariaDescription: disabled ? undefined : skipHint
        }
      )
    }
    case 'download':
      return actionButton('theme-accent', t('settings.about.action.update', 'Update'), onDownload)
    case 'restart':
      return actionButton(
        'theme-accent',
        <>
          {busy ? <Loader2 className="animate-spin" /> : null}
          {t('settings.about.action.restart', 'Restart')}
        </>,
        onRestart,
        { disabled }
      )
    case 'retry-install':
      return actionButton('outline', t('settings.about.action.retry', 'Retry'), onRestart)
    case 'quit':
      return actionButton(
        'theme-accent',
        t('updates.installOnQuit.quit', 'Quit Orca'),
        () => void window.api.app.quit().catch(console.error)
      )
  }
}
