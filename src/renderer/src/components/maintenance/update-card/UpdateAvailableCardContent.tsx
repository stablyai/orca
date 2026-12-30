import { useState } from 'react'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import type { ChangelogData } from '../../../../../shared/updater/update-status-types'
import { Button } from '../../ui/button'
import { Collapse } from '../../ui/collapse'
import { NoticeCloseButton } from '../../ui/notice-close-button'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

function isAnimatedGif(url: string | undefined): boolean {
  return typeof url === 'string' && url.toLowerCase().endsWith('.gif')
}

/** A package manager owns this install: the release is real but Orca can never apply it here. */
function ExternallyManagedNote(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="text-xs leading-relaxed text-muted-foreground">
      {t(
        'auto.components.UpdateCard.7f1a4c9e02',
        'Your system package manager installed Orca, so update it from there — Orca cannot install this release itself.'
      )}
    </p>
  )
}

export function UpdateAvailableContent({
  version,
  releaseUrl,
  changelog,
  onUpdate,
  onClose,
  externallyManaged = false
}: {
  version: string
  releaseUrl?: string
  changelog: ChangelogData | null
  onUpdate: () => void
  onClose: () => void
  externallyManaged?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // The one-time tip carries the continuity note until seen; don't repeat it here.
  const prefersReducedMotion = usePrefersReducedMotion()
  const [mediaFailed, setMediaFailed] = useState(false)
  const [mediaLoaded, setMediaLoaded] = useState(false)
  const reassuranceSeen = useAppStoreKey('updateReassuranceSeen')
  const release = changelog?.release ?? null
  const releasesBehind = changelog?.releasesBehind ?? null
  const showMedia = Boolean(
    release?.mediaUrl && !mediaFailed && !(prefersReducedMotion && isAnimatedGif(release.mediaUrl))
  )
  const effectiveReleaseUrl = release ? release.releaseNotesUrl : releaseUrl

  return (
    <div className={release ? 'flex flex-col p-4' : 'flex flex-col p-3.5'}>
      <NoticeCloseButton
        label={t('auto.components.UpdateCard.318d3b4bc7', 'Dismiss update')}
        onClick={onClose}
      />
      <h3 className="text-sm font-semibold">
        {release ? (
          <>
            {t('auto.components.UpdateCard.f58b5c57a6', 'New:')} {release.title}
          </>
        ) : (
          t('auto.components.UpdateCard.9abc59f814', 'Update Available')
        )}
      </h3>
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
                onError={() => setMediaFailed(true)}
                onLoad={() => setMediaLoaded(true)}
              />
            </div>
          </div>
        ) : null}
      </Collapse>
      <Collapse open={Boolean(release)}>
        {release ? (
          <p className="pt-3 text-sm text-muted-foreground">
            {release.description}
            {releasesBehind !== null && releasesBehind > 1 && (
              <>
                {' '}
                <button
                  type="button"
                  className="inline text-xs text-muted-foreground/70 underline hover:text-foreground"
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
        ) : null}
      </Collapse>
      {!release ? (
        <>
          <p className="mt-2.5 text-sm text-muted-foreground">
            {t('auto.components.UpdateCard.05ad78a6d1', 'Orca v{{value0}} is ready.', {
              value0: version
            })}
          </p>
          {externallyManaged ? (
            <div className="mt-2.5">
              <ExternallyManagedNote />
            </div>
          ) : (
            reassuranceSeen && (
              <p className="mt-2.5 text-xs leading-relaxed text-muted-foreground">
                {t(
                  'auto.components.UpdateCard.b1d867f4fb',
                  "Your terminal sessions won't be interrupted during the update."
                )}
              </p>
            )
          )}
        </>
      ) : null}
      {effectiveReleaseUrl && (
        <button
          type="button"
          className={
            release
              ? 'mt-3 self-start text-xs text-muted-foreground underline hover:text-foreground'
              : 'mt-2.5 self-start text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground'
          }
          onClick={(event) => openAppHttpLink(effectiveReleaseUrl, { event })}
        >
          {release
            ? t('auto.components.UpdateCard.aad383aecc', 'Release notes')
            : t('auto.components.UpdateCard.44324ef542', 'Release notes')}
        </button>
      )}
      {release && externallyManaged ? (
        <div className="mt-3">
          <ExternallyManagedNote />
        </div>
      ) : !externallyManaged ? (
        <Button
          variant="default"
          size="sm"
          onClick={onUpdate}
          className="mt-3 w-full cursor-pointer"
        >
          {t('auto.components.UpdateCard.ec8fe71cfc', 'Update')}
        </Button>
      ) : null}
    </div>
  )
}
