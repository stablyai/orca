import { useEffect, useId, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { useTopoTeamFeatureBlocked } from '@/lib/topo-team-policy'
import { TOPO_CLOUD_TEAM_POLICY_FLAGS } from '../../../../shared/topo-profiles/topo-cloud-team-policy'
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
<<<<<<< HEAD
import { useClaudeArtifactCatalog } from './use-claude-artifact-catalog'
import { useClaudeArtifactDeletion } from './use-claude-artifact-deletion'
=======
import { appStoreActions } from '@/store/actions'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32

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
<<<<<<< HEAD
  const closePage = useAppStore((state) => state.closeArtifactsPage)
  const authStatus = useAppStore((state) => state.topoProfileAuthStatus)
  const refreshAuth = useAppStore((state) => state.refreshCurrentTopoProfileAuth)
  const openSettingsPage = useAppStore((state) => state.openSettingsPage)
  const openSettingsTarget = useAppStore((state) => state.openSettingsTarget)
=======
  const closePage = appStoreActions.closeArtifactsPage
  const authStatus = useAppStore((state) => state.orcaProfileAuthStatus)
  const refreshAuth = appStoreActions.refreshCurrentOrcaProfileAuth
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  // Claim publishing is blocked only after settings load; sharing requires explicit capability opt-in.
  const publishingBlockedByTeam = useTopoTeamFeatureBlocked(
    TOPO_CLOUD_TEAM_POLICY_FLAGS.artifactSharing
  )
  const publishingBlocked = useAppStore((state) =>
    state.settings ? state.settings.artifactSharingEnabled !== true : false
  )
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null)
  const signedIn = authStatus?.state === 'connected'
  const needsReconnect = authStatus?.state === 'reconnect-required'
  const openAccountSettings = (): void => {
    openSettingsTarget({ pane: 'topo-account', repoId: null })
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
    loadArtifacts,
    loadMoreArtifacts,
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
  const claudeCatalog = useClaudeArtifactCatalog()
  const claudeDeletion = useClaudeArtifactDeletion(claudeCatalog.remove)
  // Claude artifacts need no Topo account, so they keep the catalog open without one.
  const hasClaude = claudeCatalog.entries.length > 0 || claudeCatalog.hasMore
  const topoHasMore = signedIn && Boolean(nextCursor)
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
      if (event.key !== 'Escape' || event.defaultPrevented) {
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

  // A true total only (D1 R6): every page is loaded, nothing is loading and the last load did not fail.
  const topoCount =
    signedIn && hasLoadedCurrentPage && !loading && !error && !nextCursor ? artifacts.length : null
  const claudeCount =
    claudeCatalog.loading || claudeCatalog.hasMore ? null : claudeCatalog.entries.length
  const artifactCount =
    claudeCount === null
      ? null
      : signedIn
        ? topoCount === null
          ? null
          : topoCount + claudeCount
        : claudeCount || null
  const errorNotice = error ? (
    <ArtifactsPageErrorBanner
      error={error}
      loading={loading}
      onRetry={() => void loadArtifacts()}
    />
  ) : null

  return (
    <RailPage as="main" id={pageId} tabIndex={-1} className="outline-none">
      <RailPageHeader
        title={t('auto.components.artifacts.ArtifactsPage.title', 'Artifacts')}
        count={artifactCount}
        actions={
          signedIn || hasClaude ? (
            <RailPageRefreshButton
              label={t('auto.components.artifacts.ArtifactsPage.refresh', 'Refresh')}
              busy={loading || claudeCatalog.loading}
              onRefresh={() => {
                if (signedIn) {
                  void loadArtifacts()
                }
                void claudeCatalog.reload()
              }}
            />
          ) : null
        }
      />
      {!signedIn && !hasClaude ? (
        <>
          {errorNotice}
          <ArtifactsPageAuthState
            needsReconnect={needsReconnect}
            configured={authStatus?.configured === true}
            onOpenAccountSettings={openAccountSettings}
          />
        </>
      ) : loading && artifacts.length === 0 && !hasClaude ? (
        <>
          {errorNotice}
          <ArtifactsPageSkeleton />
        </>
      ) : artifacts.length === 0 && !hasClaude ? (
        <>
          {errorNotice}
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
        </>
      ) : (
        <ArtifactCollection
          artifacts={signedIn ? artifacts : []}
          deleteBusy={deleteBusy}
          deletingSlugs={deletingSlugs}
          filterButtonRef={filterButtonRef}
          restoreFocus={restoreFocus}
          selectedSlug={selectedSlug}
          selectArtifact={setSelectedSlug}
          deleteArtifacts={deleteArtifacts}
          clearSelectionRef={clearSelectionRef}
          hasMore={topoHasMore || claudeCatalog.hasMore}
          loadingMore={loadingMore || claudeCatalog.loadingMore}
          loadMore={() => {
            if (topoHasMore) {
              void loadMoreArtifacts()
            }
            if (claudeCatalog.hasMore) {
              void claudeCatalog.loadMore()
            }
          }}
          notice={errorNotice}
          claude={{
            entries: claudeCatalog.entries,
            deletingKey: claudeDeletion.deletingKey,
            deleteClaudeArtifact: claudeDeletion.deleteClaudeArtifact
          }}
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
