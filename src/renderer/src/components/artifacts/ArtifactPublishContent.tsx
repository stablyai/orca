import { ArrowRight, Loader2, Share2 } from 'lucide-react'
import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { OrcaSignInButton, OrcaSignInWaitNotice } from '../orca-profiles/OrcaSignInProgress'
import { ArtifactPublishedLinkPanel } from './ArtifactPublishedLinkPanel'
import type { PreparedArtifactRequest } from './artifact-publish-flow'

export type PublishedLinkLookup = {
  key: string
  status: 'loading' | 'loaded' | 'error'
  shareUrl: string | null
}

export function ArtifactPublishContent({
  authStatus,
  teamBlocked,
  sharingEnabled,
  publishing,
  currentLookup,
  held,
  onRetry,
  onPublish,
  openArtifactsSettings
}: {
  authStatus: OrcaProfileAuthStatus | null
  teamBlocked: boolean
  sharingEnabled: boolean
  publishing: boolean
  currentLookup: PublishedLinkLookup | null
  held: PreparedArtifactRequest | null
  onRetry: () => void
  onPublish: () => void
  openArtifactsSettings: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const signedIn = authStatus?.state === 'connected'
  const checkingLink =
    signedIn && currentLookup?.status !== 'loaded' && currentLookup?.status !== 'error'
  const publishedLink = currentLookup?.status === 'loaded' ? currentLookup.shareUrl : null
  return (
    <>
      <div className="space-y-1 border-b border-border/60 px-4 py-3.5">
        <h3 className="text-sm font-semibold">
          {t('auto.components.artifacts.ArtifactPublishButton.confirmTitle', 'Share as artifact')}
        </h3>
        <p className="text-xs leading-5 text-muted-foreground">
          {publishedLink
            ? t(
                'auto.components.artifacts.ArtifactPublishButton.publishedDescription',
                'Anyone with this link can view the shared file.'
              )
            : t(
                'auto.components.artifacts.ArtifactPublishButton.confirmDescription',
                'This publishes the current file at a link anyone with the URL can view.'
              )}
        </p>
      </div>

      <div className="space-y-3 p-4">
        {!signedIn ? (
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <p className="text-xs font-medium">
                {t('auto.components.artifacts.ArtifactPublishButton.accountTitle', 'Quibo account')}
              </p>
              <p className="text-[11px] leading-4 text-muted-foreground">
                {t(
                  'auto.components.artifacts.ArtifactPublishButton.accountDescription',
                  'Sign in to create and manage this link.'
                )}
              </p>
            </div>
            <OrcaSignInButton
              variant="outline"
              size="xs"
              disabled={authStatus?.configured !== true}
            >
              {authStatus?.state === 'reconnect-required'
                ? t('auto.components.artifacts.ArtifactPublishButton.signInAgain', 'Sign in again')
                : t('auto.components.artifacts.ArtifactPublishButton.signIn', 'Sign in')}
            </OrcaSignInButton>
          </div>
        ) : null}
        {!signedIn ? <OrcaSignInWaitNotice /> : null}

        {!sharingEnabled ? (
          <div className={cn('space-y-2', !signedIn && 'border-t border-border/60 pt-3')}>
            <div className="space-y-0.5">
              <p className="text-xs font-medium">
                {teamBlocked
                  ? t(
                      'settings.artifacts.teamDisabled',
                      'Artifact sharing is turned off by your team.'
                    )
                  : t(
                      'auto.components.artifacts.ArtifactPublishButton.publishingOffTitle',
                      'Artifact sharing is off'
                    )}
              </p>
              {!teamBlocked && (
                <p className="text-[11px] leading-4 text-muted-foreground">
                  {t(
                    'auto.components.artifacts.ArtifactPublishButton.publishingOffDescription',
                    'Learn about public links and enable sharing in Settings.'
                  )}
                </p>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full"
              onClick={openArtifactsSettings}
            >
              {t(
                'auto.components.artifacts.ArtifactPublishButton.openSettings',
                'Open Artifacts settings'
              )}
              <ArrowRight />
            </Button>
          </div>
        ) : null}

        {checkingLink ? (
          <div className="flex items-center justify-center gap-2 py-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            {t(
              'auto.components.artifacts.ArtifactPublishButton.checkingLink',
              'Checking for an existing link…'
            )}
          </div>
        ) : currentLookup?.status === 'error' ? (
          <div className="space-y-2">
            <p className="text-xs leading-5 text-muted-foreground">
              {t(
                'auto.components.artifacts.ArtifactPublishButton.checkFailed',
                'Could not check for an existing link.'
              )}
            </p>
            <Button type="button" variant="outline" size="sm" className="w-full" onClick={onRetry}>
              {t('auto.components.artifacts.ArtifactPublishButton.tryAgain', 'Try again')}
            </Button>
          </div>
        ) : held ? (
          <div className="space-y-2">
            <p className="text-xs leading-5 text-muted-foreground">{held.notice}</p>
            <Button
              type="button"
              size="sm"
              className="w-full"
              disabled={!signedIn || !sharingEnabled || publishing}
              onClick={onPublish}
            >
              {publishing ? <Loader2 className="animate-spin" /> : <Share2 />}
              {t('auto.components.artifacts.ArtifactPublishButton.shareAnyway', 'Share anyway')}
            </Button>
          </div>
        ) : publishedLink ? (
          <ArtifactPublishedLinkPanel
            key={publishedLink}
            shareUrl={publishedLink}
            publishing={publishing}
            sharingEnabled={sharingEnabled}
            onUpdate={onPublish}
          />
        ) : (
          <Button
            type="button"
            size="sm"
            className="w-full"
            disabled={!signedIn || !sharingEnabled || publishing}
            onClick={onPublish}
          >
            {publishing ? <Loader2 className="animate-spin" /> : <Share2 />}
            {publishing
              ? t('auto.components.artifacts.ArtifactPublishButton.sharing', 'Sharing…')
              : t(
                  'auto.components.artifacts.ArtifactPublishButton.sharePublicLink',
                  'Generate link'
                )}
          </Button>
        )}
      </div>
    </>
  )
}
