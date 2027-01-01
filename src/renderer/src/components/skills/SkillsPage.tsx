import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Share2, Trash2 } from 'lucide-react'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { discoverSkillsForRuntimeTarget } from '@/runtime/skills/configuration/runtime-skills-client'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useActiveSkillDiscoveryRuntimeTarget } from '@/hooks/skills/discovery/use-active-skill-discovery-runtime-target'
import { useMountedRef } from '@/hooks/useMountedRef'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { UNRESOLVED_OWNER_HOST_ID } from '#shared/execution-host/execution-host'
import type { DiscoveredSkill, SkillDiscoveryResult } from '#shared/skills/discovery/skills'
import { MAX_SKILL_DELETE_BATCH } from '#shared/skills/deletion/skill-delete-contract'
import { SkillsList } from './catalog/SkillsList'
import { SkillsPageHeader } from './catalog/SkillsPageHeader'
import { SkillsFilterToolbar } from './catalog/SkillsFilterToolbar'
import { SkillsSelectionHeader } from './catalog/SkillsSelectionHeader'
import {
  SkillsEmptyState,
  SkillsListSkeleton,
  SkillsNoMatchesState,
  SkillsRemoteShareNotice,
  SkillsScanErrorBand
} from './catalog/skills-page-states'
import { SkillsPageDialogs } from './SkillsPageDialogs'
import { RailPage, RailPageScroll } from '@/components/rail-page/RailPage'
import { RailPageRefreshButton } from '@/components/rail-page/RailPageHeader'
import { scannedSkillSourceCount, summarizeSkillSources } from './catalog/skill-source-inventory'
import { useSkillDiscoveryHostLabel } from './catalog/use-skill-discovery-host-label'
import {
  activeSkillsFilters,
  countSkillsBySource,
  filterSkills,
  type SkillsFilterState
} from './catalog/skills-filter'
import { skillAgentByRootPath, skillAgentOptions } from './catalog/skill-agent-filter'
import { SkillSharedLinksView } from './sharing/SkillSharedLinksView'
import { useOwnedSkillShares } from './sharing/use-owned-skill-shares'
import type { SkillsPageView } from './catalog/skills-page-view'
import { useSkillsPageKeyboardNavigation } from './catalog/use-skills-page-keyboard-navigation'
import { useTranslate } from '@/i18n/use-translate'
import { skillSourceLabelsByEnglish } from '@/lib/host-copy/host-copy-text'
import {
  INSTALLED_AGENT_SKILLS_CHANGED_EVENT,
  INSTALLED_AGENT_SKILLS_REFRESHED_EVENT
} from '@/hooks/skills/discovery/installed-agent-skills-change-event'
import {
  addShareableSkillResults,
  eligibleShareSkillCount,
  retainedShareableSkillSelection,
  updatedSkillSelection
} from './sharing/skill-share-selection'
import {
  addDeletableSkillResults,
  eligibleDeleteSkillCount,
  retainedDeletableSkillSelection
} from './deletion/skill-delete-selection'
import { skillDeleteActionLabel } from './deletion/skill-delete-copy'
import { shareSelectionActionLabel } from './presentation/skill-display-labels'
import { SkillDeleteResultBand } from './deletion/SkillDeleteResultBand'
import { useSkillDeleteFlow } from './deletion/use-skill-delete-flow'
import { appStoreActions } from '@/store/actions'

const EMPTY_SKILLS: DiscoveredSkill[] = []
const NO_FILTERS: SkillsFilterState = {
  query: '',
  sourceKind: 'all',
  agent: 'all'
}

type SkillScanState = {
  runtimeTarget: RuntimeClientTarget
  result: SkillDiscoveryResult | null
  error: { detail?: string } | null
}

export default function SkillsPage(): React.JSX.Element {
  const t = useTranslate()
  const closeSkillsPage = appStoreActions.closeSkillsPage
  const pendingSkillShareId = useAppStoreKey('pendingSkillShareId')
  const clearPendingSkillShare = appStoreActions.clearPendingSkillShare
  const pendingSkillsSharedView = useAppStoreKey('pendingSkillsSharedView')
  const clearPendingSkillsSharedView = appStoreActions.clearPendingSkillsSharedView
  const runtimeTarget = useActiveSkillDiscoveryRuntimeTarget()
  const hostLabel = useSkillDiscoveryHostLabel(runtimeTarget)
  const [scanState, setScanState] = useState<SkillScanState | null>(null)
  // Target identity changes on host switches and same-ID re-pairs.
  const currentScan = scanState?.runtimeTarget === runtimeTarget ? scanState : null
  const result = currentScan?.result ?? null
  const [loading, setLoading] = useState(true)
  const scanError = currentScan?.error ?? null
  const [shareSkills, setShareSkills] = useState<DiscoveredSkill[]>([])
  const [selectionMode, setSelectionMode] = useState<'share' | 'delete' | null>(null)
  const [selectedSkillIds, setSelectedSkillIds] = useState<Set<string>>(() => new Set())
  const [installOpen, setInstallOpen] = useState(false)
  const [installLink, setInstallLink] = useState('')
  const [managementOpen, setManagementOpen] = useState(false)
  const [filters, setFilters] = useState<SkillsFilterState>(NO_FILTERS)
  const [view, setView] = useState<SkillsPageView>('skills')
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const ownedShares = useOwnedSkillShares()
  const mountedRef = useMountedRef()
  const scanGenerationRef = useRef(0)
  // Keep selection mode in a ref so changing modes cannot trigger discovery; mode changes already clear selection.
  const selectionModeRef = useRef(selectionMode)
  useEffect(() => {
    selectionModeRef.current = selectionMode
  }, [selectionMode])

  const loadSkills = useCallback(
    async (refresh = false): Promise<void> => {
      setLoading(true)
      // Guard generations because a cold local scan can resolve after a newer remote scan.
      const scanGeneration = ++scanGenerationRef.current
      const isCurrentScan = (): boolean =>
        mountedRef.current && scanGeneration === scanGenerationRef.current
      if (!runtimeTarget) {
        // Wait for the owner instead of substituting client-local skills for an unresolved remote target.
        return
      }
      try {
        const nextResult = await discoverSkillsForRuntimeTarget(
          runtimeTarget,
          refresh ? { refresh: true } : undefined
        )
        const local = runtimeTarget.kind === 'local'
        if (isCurrentScan()) {
          setScanState({ runtimeTarget, result: nextResult, error: null })
          setSelectedSkillIds((current) =>
            selectionModeRef.current === 'delete'
              ? retainedDeletableSkillSelection(current, nextResult.skills)
              : retainedShareableSkillSelection(current, nextResult.skills, local)
          )
        }
      } catch (error) {
        console.error('Failed to discover skills:', error)
        if (isCurrentScan()) {
          // Persist scan errors with retry because toasts disappear before the user can act.
          setScanState((current) => ({
            runtimeTarget,
            result: current?.runtimeTarget === runtimeTarget ? current.result : null,
            error: { detail: readIpcErrorDetail(error) }
          }))
        }
      } finally {
        if (isCurrentScan()) {
          setLoading(false)
        }
      }
    },
    [mountedRef, runtimeTarget]
  )

  // Skill ids come only from the path, so a tick could move to the same path on another machine.
  useEffect(() => setSelectedSkillIds(new Set()), [runtimeTarget])

  useEffect(() => {
    void loadSkills()
  }, [loadSkills])

  useEffect(() => {
    const refresh = (): void => void loadSkills(true)
    window.addEventListener(INSTALLED_AGENT_SKILLS_CHANGED_EVENT, refresh)
    return () => window.removeEventListener(INSTALLED_AGENT_SKILLS_CHANGED_EVENT, refresh)
  }, [loadSkills])

  const exitSelection = useCallback((): void => {
    setSelectionMode(null)
    setSelectedSkillIds(new Set())
  }, [])

  useEffect(() => {
    if (pendingSkillsSharedView) {
      exitSelection()
      setView('shared')
      setFilters(NO_FILTERS)
      clearPendingSkillsSharedView()
    }
  }, [clearPendingSkillsSharedView, exitSelection, pendingSkillsSharedView])

  useEffect(() => {
    if (!pendingSkillShareId || installOpen) {
      return
    }
    setInstallLink(`https://app.orca.dev/skills/share/${pendingSkillShareId}`)
    setInstallOpen(true)
    clearPendingSkillShare()
  }, [clearPendingSkillShare, installOpen, pendingSkillShareId])

  const deleteFlow = useSkillDeleteFlow(runtimeTarget, hostLabel, () => {
    exitSelection()
    // Refresh this page explicitly and notify other consumers separately to avoid a duplicate host scan.
    void loadSkills(true)
    window.dispatchEvent(new Event(INSTALLED_AGENT_SKILLS_REFRESHED_EVENT))
  })

  // Clear search between skills and shared links because their query domains differ.
  const exitSharedLinks = useCallback((): void => {
    setView('skills')
    setFilters((current) => ({ ...NO_FILTERS, sourceKind: current.sourceKind }))
  }, [])

  const openSharedLinks = useCallback((): void => {
    exitSelection()
    setView('shared')
    setFilters((current) => ({ ...NO_FILTERS, sourceKind: current.sourceKind }))
  }, [exitSelection])

  useSkillsPageKeyboardNavigation({
    closeSkillsPage,
    exitSelection,
    exitSharedLinks,
    selectionMode,
    view
  })

  const skills = result?.skills ?? EMPTY_SKILLS
  const local = runtimeTarget?.kind === 'local'
  const agentByRootPath = useMemo(() => skillAgentByRootPath(result), [result])
  const agentOptions = useMemo(() => skillAgentOptions(result), [result])
  const activeFilters = useMemo(
    () => activeSkillsFilters(filters, agentOptions),
    [agentOptions, filters]
  )
  const sourceLabels = useMemo(() => skillSourceLabelsByEnglish(result?.sources, t), [result, t])
  const visibleSkills = useMemo(
    () => filterSkills(skills, activeFilters, agentByRootPath, sourceLabels),
    [activeFilters, agentByRootPath, skills, sourceLabels]
  )
  const sourceCounts = useMemo(() => countSkillsBySource(skills), [skills])
  const sourceEntries = useMemo(() => summarizeSkillSources(result), [result])
  const eligibleCount =
    selectionMode === 'delete'
      ? eligibleDeleteSkillCount(visibleSkills)
      : eligibleShareSkillCount(visibleSkills, skills, selectedSkillIds, local)
  const deleting = selectionMode === 'delete'
  const addSelected = (
    current: ReadonlySet<string>,
    results: readonly DiscoveredSkill[]
  ): Set<string> =>
    deleting
      ? addDeletableSkillResults(current, skills, results)
      : addShareableSkillResults(current, skills, results, local)
  const openInstallDialog = (): void => {
    setInstallLink('')
    setInstallOpen(true)
  }

  const closeShare = (): void => {
    setShareSkills([])
    exitSelection()
  }
  const changeInstallOpen = (next: boolean): void => {
    setInstallOpen(next)
    if (!next) {
      setInstallLink('')
    }
  }
  const totalCount =
    result &&
    !loading &&
    !scanError &&
    sourceEntries.every(({ status }) => status !== 'unavailable')
      ? skills.length
      : null
  const refreshing = view === 'shared' ? ownedShares.loading : loading
  const refreshSkills = (): void => {
    // After a failed scan, join the walk a slow host may still be running instead of starting another.
    void loadSkills(!scanError)
  }
  const refresh = view === 'shared' ? ownedShares.refresh : refreshSkills
  const startSelection = (mode: 'share' | 'delete'): void => {
    if (view === 'shared') {
      exitSharedLinks()
    }
    setSelectionMode(mode)
    setSelectedSkillIds(new Set())
  }

  return (
    <RailPage as="main">
      {selectionMode ? (
        <SkillsSelectionHeader
          refresh={
            <RailPageRefreshButton
              label={t('auto.components.skills.SkillsPage.cb142070b4', 'Refresh')}
              busy={refreshing}
              onRefresh={refresh}
            />
          }
          title={
            deleting
              ? t(
                  'auto.components.skills.SkillsSelectionHeader.deleteTitle',
                  'Select skills to delete'
                )
              : t('auto.components.skills.SkillsSelectionHeader.title', 'Select skills to share')
          }
          icon={
            deleting ? (
              <Trash2 className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <Share2 className="size-4 shrink-0 text-muted-foreground" />
            )
          }
          actionIcon={deleting ? <Trash2 className="size-3.5" /> : <Share2 className="size-3.5" />}
          actionLabel={
            deleting
              ? skillDeleteActionLabel(selectedSkillIds.size, t)
              : shareSelectionActionLabel(selectedSkillIds.size, t)
          }
          destructive={deleting}
          busy={deleting && deleteFlow.running}
          selectedCount={selectedSkillIds.size}
          eligibleCount={eligibleCount}
          onSelectAll={() => setSelectedSkillIds((current) => addSelected(current, visibleSkills))}
          onClear={() => setSelectedSkillIds(new Set())}
          onCancel={exitSelection}
          onSubmit={() => {
            const selected = skills.filter((skill) => selectedSkillIds.has(skill.id))
            if (deleting) {
              void deleteFlow.requestDelete(selected)
              return
            }
            setShareSkills(selected)
          }}
        />
      ) : (
        <SkillsPageHeader
          skillCount={totalCount}
          refreshing={refreshing}
          onRefresh={refresh}
          sourceEntries={sourceEntries}
          scannedSourceCount={scannedSkillSourceCount(sourceEntries)}
          hostLabel={local ? null : hostLabel}
          onClose={closeSkillsPage}
          onStartShare={() => startSelection('share')}
          deleteSupported={deleteFlow.supported}
          deleteUnsupportedReason={deleteFlow.unsupportedReason}
          onStartDelete={() => startSelection('delete')}
          onInstallFromLink={openInstallDialog}
          onManageInstalls={() => setManagementOpen(true)}
          onOpenSharedLinks={openSharedLinks}
        />
      )}
      <SkillsFilterToolbar
        view={view}
        filters={activeFilters}
        agentOptions={agentOptions}
        sourceCounts={sourceCounts}
        totalCount={totalCount}
        resultCount={visibleSkills.length}
        linkCount={ownedShares.shares.length}
        linkCountKnown={!ownedShares.loading && !ownedShares.error}
        onOpenSharedLinks={openSharedLinks}
        onSelectSource={(sourceKind) => {
          if (view === 'shared') {
            exitSharedLinks()
          }
          setFilters((current) => ({ ...activeSkillsFilters(current, agentOptions), sourceKind }))
        }}
        onFiltersChange={setFilters}
      />
      {scanError ? (
        <SkillsScanErrorBand detail={scanError.detail} disabled={loading} onRetry={refreshSkills} />
      ) : null}
      {deleteFlow.result ? (
        <SkillDeleteResultBand result={deleteFlow.result} onDismiss={deleteFlow.dismissResult} />
      ) : null}

      {view === 'skills' && hostLabel && !local ? (
        <SkillsRemoteShareNotice hostLabel={hostLabel} />
      ) : null}

      <RailPageScroll
        ref={setScrollElement}
        as="section"
        className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto"
      >
        <div className="py-2" data-skills-page-list="true">
          {view === 'shared' ? (
            <div className="rail-page-row-gutter">
              <SkillSharedLinksView query={filters.query} shares={ownedShares} />
            </div>
          ) : (
            <>
              {loading && skills.length === 0 ? (
                <SkillsListSkeleton />
              ) : visibleSkills.length > 0 ? (
                <SkillsList
                  skills={visibleSkills}
                  allSkills={skills}
                  local={local}
                  ownerHostId={
                    runtimeTarget ? getRuntimeTargetHostId(runtimeTarget) : UNRESOLVED_OWNER_HOST_ID
                  }
                  agentByRootPath={agentByRootPath}
                  sourceLabels={sourceLabels}
                  selectedIds={selectedSkillIds}
                  selectionMode={selectionMode}
                  scrollElement={scrollElement}
                  deleteSupported={deleteFlow.supported}
                  deleteUnsupportedReason={deleteFlow.unsupportedReason}
                  onSelectedChange={(skillId, selected) =>
                    setSelectedSkillIds((current) =>
                      updatedSkillSelection(
                        current,
                        skillId,
                        selected,
                        selectionMode === 'delete' ? MAX_SKILL_DELETE_BATCH : undefined
                      )
                    )
                  }
                  onSelectResults={(results) =>
                    setSelectedSkillIds((current) => addSelected(current, results))
                  }
                  onShare={setShareSkills}
                  onDelete={deleteFlow.requestDelete}
                />
              ) : skills.length > 0 ? (
                <SkillsNoMatchesState onClearFilters={() => setFilters(NO_FILTERS)} />
              ) : result ? (
                <SkillsEmptyState onRefresh={refreshSkills} onInstallFromLink={openInstallDialog} />
              ) : null}
            </>
          )}
        </div>
      </RailPageScroll>

      <SkillsPageDialogs
        shareSkills={shareSkills}
        installLink={installLink}
        installOpen={installOpen}
        managementOpen={managementOpen}
        onCloseShare={closeShare}
        onInstallOpenChange={changeInstallOpen}
        onManagementOpenChange={setManagementOpen}
      />
    </RailPage>
  )
}
