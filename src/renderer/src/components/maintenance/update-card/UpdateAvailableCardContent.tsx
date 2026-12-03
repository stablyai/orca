import { X } from 'lucide-react'
import type { ChangelogData, UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { Button } from '../../ui/button'
import { useAppStore } from '../../../store/index'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

function isAnimatedGif(url: string | undefined): boolean {
  return typeof url === 'string' && url.toLowerCase().endsWith('.gif')
}

type ExternalManagement = Extract<UpdateStatus, { state: 'available' }>['externallyManaged']

function ExternallyManagedNote({
  management
}: {
  management: ExternalManagement
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {management === 'unsupervised-serve'
        ? t(
            'updates.manualServe.guidance',
            'Orca is running as a server without an update supervisor. Update it on this computer using your usual install method.'
          )
        : t(
            'auto.components.UpdateCard.7f1a4c9e02',
            'Your system package manager installed Orca, so update it from there — Orca cannot install this release itself.'
          )}
    </p>
  )
}

export function UpdateAvailableRichContent({
  release,
  releaseUrl,
  releasesBehind,
  prefersReducedMotion,
  mediaFailed,
  mediaLoaded,
  onMediaError,
  onMediaLoad,
  onUpdate,
  onClose,
  externallyManaged = false
}: {
  release: NonNullable<ChangelogData['release']>
  releaseUrl?: string
  releasesBehind: number | null
  prefersReducedMotion: boolean
  mediaFailed: boolean
  mediaLoaded: boolean
  onMediaError: () => void
  onMediaLoad: () => void
  onUpdate: () => void
  onClose: () => void
  externallyManaged?: ExternalManagement
}): React.JSX.Element {
  const t = useTranslate()
  const manualServe = externallyManaged === 'unsupervised-serve'
  const footerUrl = manualServe ? releaseUrl : release.releaseNotesUrl
  const showMedia =
    release.mediaUrl && !mediaFailed && !(prefersReducedMotion && isAnimatedGif(release.mediaUrl))
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {t('auto.components.UpdateCard.f58b5c57a6', 'New:')} {release.title}
        </h3>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 min-w-[44px] min-h-[44px] -m-2"
          onClick={onClose}
          aria-label={t('auto.components.UpdateCard.318d3b4bc7', 'Dismiss update')}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      {showMedia && (
        <div className="relative overflow-hidden rounded-md">
          {!mediaLoaded && (
            <div
              className="w-full bg-muted/50 animate-pulse rounded-md"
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
      )}
      <p className="text-sm text-muted-foreground">
        {release.description}
        {releasesBehind !== null && releasesBehind > 1 && (
          <>
            {' '}
            <button
              type="button"
              className="text-xs text-muted-foreground/70 underline hover:text-foreground inline"
              onClick={(event) => openAppHttpLink(release.releaseNotesUrl, { event })}
            >
              {t(
                'auto.components.UpdateCard.moreSinceLastUpdate',
                '+{{count}} more since your last update',
                { count: releasesBehind - 1 }
              )}
            </button>
          </>
        )}
      </p>
      {footerUrl && (
        <button
          type="button"
          className="text-xs text-muted-foreground underline hover:text-foreground self-start"
          onClick={(event) => openAppHttpLink(footerUrl, { event })}
        >
          {manualServe
            ? t('auto.components.UpdateCard.47126bcf57', 'Download Manually')
            : t('auto.components.UpdateCard.aad383aecc', 'Release notes')}
        </button>
      )}
      {externallyManaged ? (
        <ExternallyManagedNote management={externallyManaged} />
      ) : (
        <Button variant="default" size="sm" onClick={onUpdate} className="w-full cursor-pointer">
          {t('auto.components.UpdateCard.ec8fe71cfc', 'Update')}
        </Button>
      )}
    </div>
  )
}

export function UpdateAvailableSimpleContent({
  version,
  releaseUrl,
  onUpdate,
  onClose,
  externallyManaged = false
}: {
  version: string
  releaseUrl?: string
  onUpdate: () => void
  onClose: () => void
  externallyManaged?: ExternalManagement
}): React.JSX.Element {
  const t = useTranslate()
  // The one-time tip carries the continuity note until seen; don't repeat it here.
  const reassuranceSeen = useAppStore((state) => state.updateReassuranceSeen)
  return (
    <div className="flex flex-col gap-2.5 p-3.5">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {t('auto.components.UpdateCard.9abc59f814', 'Update Available')}
        </h3>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 min-w-[44px] min-h-[44px] -m-2"
          onClick={onClose}
          aria-label={t('auto.components.UpdateCard.318d3b4bc7', 'Dismiss update')}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        {t('auto.components.UpdateCard.05ad78a6d1', 'Orca v{{value0}} is ready.', {
          value0: version
        })}
      </p>
      {externallyManaged ? (
        <ExternallyManagedNote management={externallyManaged} />
      ) : (
        reassuranceSeen && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t(
              'auto.components.UpdateCard.b1d867f4fb',
              "Your terminal sessions won't be interrupted during the update."
            )}
          </p>
        )
      )}
      {releaseUrl && (
        <button
          type="button"
          className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground self-start"
          onClick={(event) => openAppHttpLink(releaseUrl, { event })}
        >
          {externallyManaged === 'unsupervised-serve'
            ? t('auto.components.UpdateCard.47126bcf57', 'Download Manually')
            : t('auto.components.UpdateCard.44324ef542', 'Release notes')}
        </button>
      )}
      {!externallyManaged && (
        <Button
          variant="default"
          size="sm"
          onClick={onUpdate}
          className="mt-0.5 w-full cursor-pointer"
        >
          {t('auto.components.UpdateCard.ec8fe71cfc', 'Update')}
        </Button>
      )}
    </div>
  )
}
