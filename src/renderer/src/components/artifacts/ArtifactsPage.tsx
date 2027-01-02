import { useEffect, useId, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { ArtifactCollection } from './ArtifactCollection'
import { RailPage } from '@/components/rail-page/RailPage'
import { RailPageHeader, RailPageRefreshButton } from '@/components/rail-page/RailPageHeader'
import { ArtifactDetailDrawer } from './ArtifactDetailDrawer'
import { ArtifactsPageSkeleton } from './ArtifactsPageSkeleton'
import {
  ArtifactsPageAuthState,
  ArtifactsPageEmptyState,
  ArtifactsPageErrorBanner
} from './ArtifactsPageStates'
import { useArtifactPagination } from './useArtifactPagination'
import { useArtifactDeletion } from './use-artifact-deletion'
import { ArtifactLiveRegion } from './ArtifactLiveRegion'
import { appStoreActions } from '@/store/actions'

/** Why after a frame: the pressed control (pill ×, Clear, Delete, a deleted row) unmounts on commit and
 * drops focus to body. Only then does focus move: to the Filters button, or to the page itself once the
 * list and its Filters button are gone (the last row was deleted). Focus anywhere else is left alone. */
function focusIfDropped(
  filterButtonRef: React.RefObject<HTMLButtonElement | null>,
  pageId: string
) {
  requestAnimationFrame(() => {
    const active = document.activeElement
    if (active && active !== document.body) {
      return
    }
    const filterButton = filterButtonRef.current
    const target = filterButton?.isConnected ? filterButton : document.getElementById(pageId)
    target?.focus({ preventScroll: true })
  })
}

export default function ArtifactsPage(): React.JSX.Element {
  const t = useTranslate()
  const closePage = appStoreActions.closeArtifactsPage
  const authStatus = useAppStoreKey('orcaProfileAuthStatus')
  const refreshAuth = appStoreActions.refreshCurrentOrcaProfileAuth
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  // Claim publishing is blocked only after settings load; sharing requires explicit capability opt-in.
  const publishingBlockedByTeam = useOrcaTeamFeatureBlocked(
    ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing
  )
  const publishingBlocked = useAppStoreKey('settings', (settings) =>
    settings ? settings.artifactSharingEnabled !== true : false
  )
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null)
  const signedIn = authStatus?.state === 'connected'
  const needsReconnect = authStatus?.state === 'reconnect-required'
  const openAccountSettings = (): void => {
    openSettingsTarget({ pane: 'orca-account', repoId: null, hostScope: { kind: 'local' } })
    openSettingsPage()
  }
  const {
    accountIdentity,
    artifacts,
    hasLoadedCurrentPage,
    error,
    loading,
    loadingMore,
    nextCursor,
    refreshedAtMs,
    loadArtifacts,
    loadMoreArtifacts,
    retryLoad,
    removeArtifact,
    setError
  } = useArtifactPagination(authStatus, refreshAuth)
  const { deleteBusy, deletingSlugs, deleteArtifacts, deletedAnnouncement } = useArtifactDeletion({
    accountIdentity,
    refreshAuth,
    removeArtifact,
    setError
  })
  const clearSelectionRef = useRef<(() => boolean) | null>(null)
  const filterButtonRef = useRef<HTMLButtonElement>(null)
  const pageId = useId()
  const restoreFocus = (): void => focusIfDropped(filterButtonRef, pageId)
  const selectedArtifact =
    selectedSlug === null
      ? null
      : (artifacts.find(({ artifact }) => artifact.slug === selectedSlug) ?? null)

  if (selectedSlug !== null && selectedArtifact === null) {
    // Drop a vanished selection during render so a later reload cannot reopen it.
    setSelectedSlug(null)
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      // A held Escape that cleared search or closed an overlay must not cascade into leaving the page.
      if (
        event.key !== 'Escape' ||
        event.repeat ||
        event.defaultPrevented ||
        isImeOwnedKeyboardEvent(event)
      ) {
        return
      }
      const target = event.target
      if (!(target instanceof HTMLElement)) {
        return
      }
      if (target.dataset.escapeClearsValue === 'true') {
        return
      }
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target.isContentEditable
      ) {
        event.preventDefault()
        target.blur()
        return
      }
      if (selectedSlug) {
        event.preventDefault()
        setSelectedSlug(null)
        return
      }
      if (clearSelectionRef.current?.()) {
        event.preventDefault()
        return
      }
      event.preventDefault()
      closePage()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [closePage, selectedSlug])

  // A true total only: every page is loaded, nothing is loading and the last load did not fail.
  const artifactCount =
    signedIn && hasLoadedCurrentPage && !loading && !error && !nextCursor ? artifacts.length : null
  const errorNotice = error ? (
    <ArtifactsPageErrorBanner error={error} loading={loading} onRetry={() => void retryLoad()} />
  ) : null

  return (
    <RailPage as="main" id={pageId} tabIndex={-1} className="outline-none">
      <RailPageHeader
        title={t('auto.components.artifacts.ArtifactsPage.title', 'Artifacts')}
        count={artifactCount}
        actions={
          signedIn ? (
            <RailPageRefreshButton
              label={t('auto.components.artifacts.ArtifactsPage.refresh', 'Refresh')}
              busy={loading}
              onRefresh={() => void loadArtifacts()}
            />
          ) : null
        }
      />
      {!signedIn ? (
        <>
          {errorNotice}
          <ArtifactsPageAuthState
            needsReconnect={needsReconnect}
            configured={authStatus?.configured === true}
            onOpenAccountSettings={openAccountSettings}
          />
        </>
      ) : (loading || (!hasLoadedCurrentPage && !error)) && artifacts.length === 0 ? (
        <>
          {errorNotice}
          <ArtifactsPageSkeleton />
        </>
      ) : artifacts.length === 0 ? (
        <>
          {errorNotice}
          {hasLoadedCurrentPage || publishingBlocked || publishingBlockedByTeam ? (
            <ArtifactsPageEmptyState
              hasMore={Boolean(nextCursor)}
              loadingMore={loadingMore}
              publishingBlocked={publishingBlocked}
              publishingBlockedByTeam={publishingBlockedByTeam}
              onLoadMore={() => void loadMoreArtifacts()}
              onOpenArtifactsSettings={() => {
                openSettingsTarget({ pane: 'artifacts', repoId: null })
                openSettingsPage()
              }}
            />
          ) : null}
        </>
      ) : (
        <ArtifactCollection
          artifacts={artifacts}
          deleteBusy={deleteBusy}
          deletingSlugs={deletingSlugs}
          filterButtonRef={filterButtonRef}
          restoreFocus={restoreFocus}
          selectedSlug={selectedSlug}
          selectArtifact={setSelectedSlug}
          deleteArtifacts={deleteArtifacts}
          clearSelectionRef={clearSelectionRef}
          hasMore={Boolean(nextCursor)}
          loading={loading}
          loadingMore={loadingMore}
          refreshedAtMs={refreshedAtMs}
          loadMore={() => void loadMoreArtifacts()}
          notice={errorNotice}
        />
      )}

      {/* Page-level, not in the list: deleting the last artifact unmounts the list before this reads. */}
      <ArtifactLiveRegion
        message={
          deletedAnnouncement
            ? t('auto.components.artifacts.ArtifactsPage.deleted', '{{count}} artifacts deleted', {
                count: deletedAnnouncement.count,
                defaultValue_one: '{{count}} artifact deleted'
              })
            : ''
        }
        seq={deletedAnnouncement?.seq ?? 0}
      />
      <ArtifactDetailDrawer
        item={selectedArtifact}
        deleting={selectedArtifact ? deletingSlugs.has(selectedArtifact.artifact.slug) : false}
        deleteDisabled={deleteBusy}
        onClose={() => setSelectedSlug(null)}
        onClosed={restoreFocus}
        onDelete={(target) => void deleteArtifacts([target])}
      />
    </RailPage>
  )
}
