import { useId } from 'react'
import { Minus } from 'lucide-react'
import type { ChangelogData } from '../../../../../shared/updater/update-status-types'
import { getReleaseNotesUrlForVersion } from '../../../../../shared/updater/release-channel'
import { UPDATER_FAILURE_COPY } from '../../../../../shared/updater/updater-failure-copy'
import { Button } from '../../ui/button'
import { Collapse } from '../../ui/collapse'
import { Progress } from '../../ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

function isAnimatedGif(url: string | undefined): boolean {
  return typeof url === 'string' && url.toLowerCase().endsWith('.gif')
}

export function UpdateDownloadingContent({
  version,
  percent,
  onCancel,
  changelog,
  prefersReducedMotion,
  mediaFailed,
  mediaLoaded,
  onMediaError,
  onMediaLoad,
  onCollapse,
  showReleaseNotes
}: {
  version: string
  percent: number
  onCancel?: () => void
  changelog: ChangelogData | null
  prefersReducedMotion: boolean
  mediaFailed: boolean
  mediaLoaded: boolean
  onMediaError: () => void
  onMediaLoad: () => void
  onCollapse: () => void
  showReleaseNotes: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const release = changelog?.release
  const releaseNotesUrl = release ? release.releaseNotesUrl : getReleaseNotesUrlForVersion(version)
  const showMedia = Boolean(
    release?.mediaUrl && !mediaFailed && !(prefersReducedMotion && isAnimatedGif(release.mediaUrl))
  )
  return (
    <div className="flex flex-col p-4">
      <div className="flex items-start justify-between gap-2">
        {release ? (
          <h3 className="text-sm font-semibold">
            {t('auto.components.UpdateCard.f58b5c57a6', 'New:')} {release.title}
          </h3>
        ) : (
          <h3 className="text-sm font-semibold">
            {t('auto.components.UpdateCard.558842597d', 'Downloading Update')}
          </h3>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 min-w-[44px] min-h-[44px] -m-2"
          onClick={onCollapse}
          aria-label={t('auto.components.UpdateCard.8acbdd3961', 'Minimize to status bar')}
        >
          <Minus className="size-3.5" />
        </Button>
      </div>
      <Collapse open={showMedia}>
        {release?.mediaUrl ? (
          <div className="pt-3">
            <div className="relative overflow-hidden rounded-md">
              {!mediaLoaded && (
                <div
                  className="w-full animate-pulse rounded-md bg-muted/50"
                  style={{ aspectRatio: '16/9' }}
                />
              )}
              <img
                src={release.mediaUrl}
                alt=""
                className={`w-full rounded-md ${mediaLoaded ? '' : 'absolute inset-0'}`}
                style={!mediaLoaded ? { visibility: 'hidden' } : undefined}
                onError={onMediaError}
                onLoad={onMediaLoad}
              />
            </div>
          </div>
        ) : null}
      </Collapse>
      <p className="mt-3 text-sm text-muted-foreground">
        {release
          ? release.description
          : t('auto.components.UpdateCard.93794ea932', 'Orca v{{value0}} is downloading.', {
              value0: version
            })}
      </p>
      {showReleaseNotes && releaseNotesUrl && (
        <button
          type="button"
          className="mt-3 self-start text-xs text-muted-foreground underline hover:text-foreground"
          onClick={(event) => openAppHttpLink(releaseNotesUrl, { event })}
        >
          {release
            ? t('auto.components.UpdateCard.aad383aecc', 'Release notes')
            : t('auto.components.UpdateCard.44324ef542', 'Release notes')}
        </button>
      )}
      <div className="mt-4 flex flex-col gap-2">
        <Progress value={percent} className="h-1.5" />
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {t('auto.components.UpdateCard.downloadingPercent', 'Downloading... {{percent}}%', {
              percent
            })}
          </p>
          {onCancel && (
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
              {t('common.cancel', 'Cancel')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

export function UpdateReadyToInstallContent({
  version,
  requiredByTeam,
  requiredByOrca,
  automaticInstallHeld,
  localCliBusy = false,
  onRestart,
  onClose
}: {
  version: string
  requiredByTeam?: boolean
  requiredByOrca?: boolean
  automaticInstallHeld?: boolean
  localCliBusy?: boolean
  onRestart: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const cliBusyId = useId()
  const cliBusyMessage = localCliBusy
    ? t('updates.ready.cliBusy', 'Waiting for local agent CLI update to finish')
    : undefined
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {t('auto.components.UpdateCard.17412483da', 'Ready to Install')}
        </h3>
        {!requiredByTeam && (
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 min-w-[44px] min-h-[44px] -m-2"
            onClick={onClose}
            aria-label={t('auto.components.UpdateCard.8acbdd3961', 'Minimize to status bar')}
          >
            <Minus className="size-3.5" />
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {requiredByOrca
          ? t(
              'updates.emergencyRequired.summary',
              'Orca {{version}} is required. Restart to update.',
              { version }
            )
          : requiredByTeam
            ? t(
                'updates.teamRequired.summary',
                'Your team requires Orca {{version}}. Restart to update.',
                { version }
              )
            : t(
                'auto.components.UpdateCard.6714206e5a',
                "Orca v{{value0}} is downloaded. Restart when you're ready.",
                { value0: version }
              )}
      </p>
      {automaticInstallHeld && (
        <p className="text-xs text-muted-foreground">
          {t(
            'updates.failure.automaticInstallTerminalBusy',
            UPDATER_FAILURE_COPY.automaticInstallTerminalBusy
          )}
        </p>
      )}
      {cliBusyMessage && (
        <p
          id={cliBusyId}
          className="rounded-md bg-status-warning-background px-2.5 py-1.5 text-xs text-status-warning-text"
        >
          {cliBusyMessage}
        </p>
      )}
      <Button
        variant="default"
        size="sm"
        disabled={localCliBusy}
        aria-describedby={cliBusyMessage ? cliBusyId : undefined}
        onClick={onRestart}
        className="w-full"
      >
        {t('auto.components.UpdateCard.68b235d264', 'Restart to Update')}
      </Button>
    </div>
  )
}
