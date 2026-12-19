import { ArrowRight, Files, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { OrcaSignInButton, OrcaSignInWaitNotice } from '../orca-profiles/OrcaSignInProgress'

export function ArtifactsPageErrorBanner({
  error,
  loading,
  onRetry
}: {
  error: string
  loading: boolean
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-destructive/30 bg-destructive/10 px-(--rail-page-gutter) py-2"
    >
      <p className="min-w-0 flex-1 text-xs text-destructive">{error}</p>
      <Button type="button" variant="outline" size="xs" disabled={loading} onClick={onRetry}>
        {t('auto.components.artifacts.ArtifactsPage.retry', 'Retry')}
      </Button>
    </div>
  )
}

export function ArtifactsPageAuthState({
  needsReconnect,
  configured,
  onOpenAccountSettings
}: {
  needsReconnect: boolean
  configured: boolean
  onOpenAccountSettings: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex min-h-72 flex-1 flex-col items-center justify-center gap-3 px-5 py-5 text-center md:px-8">
      <Files className="size-8 text-muted-foreground" />
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">
          {needsReconnect
            ? t(
                'auto.components.artifacts.ArtifactsPage.reconnectHeading',
                'Sign in to Quibo again'
              )
            : t(
                'auto.components.artifacts.ArtifactsPage.shareSignInHeading',
                'Sign in to share artifacts'
              )}
        </h2>
        <p className="max-w-sm text-xs leading-5 text-muted-foreground">
          {needsReconnect
            ? t(
                'auto.components.artifacts.ArtifactsPage.reconnectCopy',
                'Sign in again to view and manage the artifacts shared through your account.'
              )
            : t(
                'auto.components.artifacts.ArtifactsPage.shareSignInCopy',
                'Use your Quibo account to upload artifacts and manage their public links.'
              )}
        </p>
      </div>
      {configured ? (
        <>
          <OrcaSignInButton size="sm">
            {needsReconnect
              ? t('auto.components.artifacts.ArtifactsPage.signInAgainAction', 'Sign in again')
              : t('auto.components.artifacts.ArtifactsPage.signIn', 'Sign in to Quibo')}
          </OrcaSignInButton>
          <OrcaSignInWaitNotice className="justify-center" />
        </>
      ) : (
        <div className="flex flex-col items-center gap-2">
          <p className="max-w-sm text-xs leading-5 text-muted-foreground">
            {t(
              'auto.components.artifacts.ArtifactsPage.unconfiguredCopy',
              'Quibo account sign-in is not configured on this machine yet.'
            )}
          </p>
          <Button variant="outline" size="sm" onClick={onOpenAccountSettings}>
            {t(
              'auto.components.artifacts.ArtifactsPage.openAccountSettings',
              'Open account settings'
            )}
            <ArrowRight />
          </Button>
        </div>
      )}
    </div>
  )
}

export function ArtifactsPageEmptyState({
  hasMore,
  loadingMore,
  publishingBlocked,
  publishingBlockedByTeam,
  onLoadMore,
  onOpenArtifactsSettings
}: {
  hasMore: boolean
  loadingMore: boolean
  publishingBlocked: boolean
  publishingBlockedByTeam: boolean
  onLoadMore: () => void
  onOpenArtifactsSettings: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-5 py-5 text-center md:px-8">
      <Files className="size-8 text-muted-foreground" />
      <h2 className="text-sm font-semibold">
        {hasMore
          ? t(
              'auto.components.artifacts.ArtifactsPage.moreAvailable',
              'More artifacts are available'
            )
          : publishingBlocked || publishingBlockedByTeam
            ? t('auto.components.artifacts.ArtifactsPage.publishingOff', 'Publishing is turned off')
            : t('auto.components.artifacts.ArtifactsPage.empty', 'No shared artifacts')}
      </h2>
      <p className="max-w-sm text-xs leading-5 text-muted-foreground">
        {hasMore
          ? t(
              'auto.components.artifacts.ArtifactsPage.moreAvailableCopy',
              'Load the next page to continue.'
            )
          : publishingBlockedByTeam
            ? t('settings.artifacts.teamDisabled', 'Artifact sharing is turned off by your team.')
            : publishingBlocked
              ? t(
                  'auto.components.artifacts.ArtifactsPage.publishingOffCopy',
                  'Nothing on this device can create a public artifact link yet. Allow publishing in Settings → Artifacts, then share from an open HTML or Markdown file or ask your agent.'
                )
              : t(
                  'auto.components.artifacts.ArtifactsPage.emptyCopy',
                  'Open an HTML or Markdown file and select Share as artifact, or ask your agent to share it.'
                )}
      </p>
      {!hasMore && publishingBlocked && !publishingBlockedByTeam ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-1"
          onClick={onOpenArtifactsSettings}
        >
          {t('auto.components.artifacts.ArtifactsPage.openArtifactsSettings', 'Artifact settings')}
        </Button>
      ) : null}
      {hasMore ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-1"
          disabled={loadingMore}
          onClick={onLoadMore}
        >
          {loadingMore ? <Loader2 className="animate-spin" /> : null}
          {t('auto.components.artifacts.ArtifactCollection.loadMore', 'Load more')}
        </Button>
      ) : null}
    </div>
  )
}
