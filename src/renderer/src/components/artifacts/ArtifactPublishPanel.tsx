import { Loader2, Share2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { OrcaSignInWaitNotice } from '../orca-profiles/OrcaSignInProgress'
import { ArtifactPublishedLinkPanel } from './ArtifactPublishedLinkPanel'
import { ArtifactSharingOffNotice } from './ArtifactSharingOffNotice'
import { ArtifactSignInPrompt } from './ArtifactSignInPrompt'
import type { ArtifactPublishing } from './use-artifact-publishing'

/** What a surface's sharing needs next: sign-in, sharing turned on, the link lookup, then publish or update. */
export function ArtifactPublishPanel({
  publishing: state,
  onLeave,
  ready = true,
  publishLabel,
  updateLabel
}: {
  publishing: ArtifactPublishing
  /** Closes the surface before Artifacts settings opens. */
  onLeave: () => void
  /** False while the surface has nothing to upload yet. */
  ready?: boolean
  publishLabel?: string
  updateLabel?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { authStatus, signedIn, sharingEnabled, publishing, publishedLink, held } = state
  const cannotPublish = !signedIn || !sharingEnabled || state.busy || !ready

  const openArtifactsSettings = (): void => {
    onLeave()
    appStoreActions.openSettingsTarget({ pane: 'artifacts', repoId: null })
    appStoreActions.openSettingsPage()
  }

  return (
    <>
      {!signedIn ? (
        <ArtifactSignInPrompt
          configured={authStatus?.configured === true}
          reconnectRequired={authStatus?.state === 'reconnect-required'}
        />
      ) : null}
      {!signedIn ? <OrcaSignInWaitNotice /> : null}

      {!sharingEnabled ? (
        <ArtifactSharingOffNotice
          teamBlocked={state.teamBlocked}
          signedIn={signedIn}
          onOpenSettings={openArtifactsSettings}
        />
      ) : null}

      {state.checkingLink ? (
        <div className="flex items-center justify-center gap-2 py-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {t(
            'auto.components.artifacts.ArtifactPublishButton.checkingLink',
            'Checking for an existing link…'
          )}
        </div>
      ) : state.checkFailed ? (
        <div className="space-y-2">
          <p className="text-xs leading-5 text-muted-foreground">
            {t(
              'auto.components.artifacts.ArtifactPublishButton.checkFailed',
              'Could not check for an existing link.'
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-full"
            onClick={state.retryCheck}
          >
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
            disabled={cannotPublish}
            onClick={() => void state.publish()}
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
          updateDisabled={state.unpublishing || !ready}
          updateLabel={updateLabel}
          onUpdate={() => void state.publish()}
        />
      ) : (
        <Button
          type="button"
          size="sm"
          className="w-full"
          disabled={cannotPublish}
          onClick={() => void state.publish()}
        >
          {publishing ? <Loader2 className="animate-spin" /> : <Share2 />}
          {publishing
            ? t('auto.components.artifacts.ArtifactPublishButton.sharing', 'Sharing…')
            : (publishLabel ??
              t(
                'auto.components.artifacts.ArtifactPublishButton.sharePublicLink',
                'Generate link'
              ))}
        </Button>
      )}
    </>
  )
}
