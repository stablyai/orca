import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { XIcon } from 'lucide-react'
import {
  DASHBOARD_BUCKET_ORDER,
  type DashboardBucket,
  type DashboardCard,
  type DashboardSnapshot,
  type DashboardRevealAgentArgs as AgentRevealArgs
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { RepoIcon } from '../../../../../shared/repository/appearance/repo-icon'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keyTokenFromInput } from '../../../../../shared/keybindings/input-key-identities'
import { Badge } from '@/components/ui/badge'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { TooltipProvider } from '@/components/ui/tooltip'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { AgentKanbanLaneCardList } from './AgentKanbanLaneCardList'
import { AgentDashboardToolbar } from './AgentDashboardToolbar'
import { AgentTerminalDialog } from '../terminal-preview/AgentTerminalDialog'
import type { DashboardFilters } from '#shared/agent-status/presentation/dashboard-filters'
import {
  activeDashboardFilterCount,
  availableDashboardFilters,
  EMPTY_DASHBOARD_FILTERS
} from './agent-board-filtering'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import './agent-board-transitions.css'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSubjectReadIntent } from '@/attention/agent-subject-read-actions'
import { createDashboardBoardProjection, type DashboardLane } from './agent-board-projection'
import { dashboardCardIndex } from '../snapshot/dashboard-card-changes'
import { dashboardBucketLabel } from '@/components/dashboard/dashboard-bucket-label'

/** Relay acknowledgments to the main renderer; optional calls tolerate dev-HMR preload skew until restart. */
function ackAgentViaPopoutRelay(paneKey: string, intent: AgentSubjectReadIntent): void {
  void window.api.dashboard.ackAgent?.(paneKey, intent)
}

/** Reveal via main-window IPC; optional calls tolerate the same dev-HMR preload skew as acknowledgments. */
function revealAgentViaPopoutRelay(args: AgentRevealArgs): void {
  void window.api.dashboard.revealAgent?.(args)
}

function KanbanColumn({
  bucket,
  cards,
  lane,
  repoIconsByRepoId,
  now,
  dialogPaneKey,
  onOpenTerminal
}: {
  bucket: DashboardBucket
  cards: DashboardCard[]
  lane: DashboardLane
  repoIconsByRepoId: Record<string, RepoIcon | null> | undefined
  now: number
  dialogPaneKey: string | null
  onOpenTerminal: (card: DashboardCard) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = dashboardBucketLabel(bucket, t)
  // State, not a ref: the list's virtualizer must re-render once the parent scroller attaches.
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)

  return (
    // Cards carry attention color; keep the column neutral to avoid duplicate signaling.
    <section
      aria-label={label}
      className="flex min-w-[264px] flex-1 flex-col rounded-xl border border-border/60 bg-muted/30"
    >
      <header className="flex items-center gap-2 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
          {label}
        </span>
        <span className="ml-auto rounded-full bg-background px-1.5 text-[11px] tabular-nums text-muted-foreground">
          {lane.indexes.length}
        </span>
      </header>
      <div
        ref={setScrollElement}
        className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 pb-2"
      >
        {lane.indexes.length === 0 ? (
          <p className="px-1 py-2 text-[11px] text-muted-foreground">
            {t('dashboardPopout.bucket.empty', 'None')}
          </p>
        ) : (
          <AgentKanbanLaneCardList
            cards={cards}
            lane={lane}
            scrollElement={scrollElement}
            repoIconsByRepoId={repoIconsByRepoId}
            now={now}
            dialogPaneKey={dialogPaneKey}
            onOpenTerminal={onOpenTerminal}
          />
        )}
      </div>
    </section>
  )
}

const savedDashboardFilters = (settings: AppState['settings']): DashboardFilters =>
  settings?.agentDashboardFilters ?? EMPTY_DASHBOARD_FILTERS

type AgentKanbanBoardProps = {
  snapshot: DashboardSnapshot
  /** Fill the pop-out window or the in-window drawer’s host. */
  containerClassName?: string
  /** Default to the pop-out IPC relay; in-window hosts acknowledge directly in the store. */
  onAckAgent?: (paneKey: string, intent: AgentSubjectReadIntent) => void
  /** Default to the pop-out IPC relay; in-window hosts activate locally and close their overlay. */
  onRevealAgent?: (args: AgentRevealArgs) => void
  /** Workspace of the agent open in the dialog; null once it closes or the board unmounts. */
  onDialogWorktreeChange?: (worktreeId: string | null) => void
  /** In-window hosts provide a close control; pop-outs use native window controls. */
  onClose?: () => void
  onBrowserForeground?: () => void
  /** Board settings controls; the pop-out's store writes them through settings IPC. */
  headerActions?: React.ReactNode
}

/** Share snapshot-fed status columns across pop-out and in-window hosts with injected routing and sizing. */
export function AgentKanbanBoard({
  snapshot,
  containerClassName = 'h-screen w-screen',
  onAckAgent = ackAgentViaPopoutRelay,
  onRevealAgent = revealAgentViaPopoutRelay,
  onDialogWorktreeChange,
  onClose,
  onBrowserForeground,
  headerActions
}: AgentKanbanBoardProps): React.JSX.Element {
  const t = useTranslate()
  const visibleBuckets = useMemo(
    () =>
      DASHBOARD_BUCKET_ORDER.filter((bucket) => bucket !== 'idle' || snapshot.showIdle === true),
    [snapshot.showIdle]
  )
  const [query, setQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement>(null)
  // Saved with the board settings, so both hosts and the next launch share them.
  const savedFilters = useAppStoreKey('settings', savedDashboardFilters)
  // A pick shows until the saved value changes after its write; an overlapping save can skip that publish.
  const [pick, setPick] = useState<{
    filters: DashboardFilters
    savedAtWrite?: DashboardFilters
  } | null>(null)
  const pickIsCurrent =
    pick !== null && (pick.savedAtWrite === undefined || pick.savedAtWrite === savedFilters)
  const chosenFilters = pickIsCurrent ? pick.filters : savedFilters
  const saveFilters = (next: DashboardFilters): void => {
    setPick({ filters: next })
    appStoreActions.updateSettingsOrThrow({ agentDashboardFilters: next }).then(
      () =>
        setPick((current) =>
          current?.filters === next
            ? {
                filters: next,
                savedAtWrite: savedDashboardFilters(useAppStore.getState().settings)
              }
            : current
        ),
      (error) => {
        console.error('Failed to save dashboard filters:', error)
        setPick((current) => (current?.filters === next ? null : current))
      }
    )
  }
  const filters = useMemo(
    () => availableDashboardFilters(chosenFilters, snapshot.filterOptions),
    [chosenFilters, snapshot.filterOptions]
  )
  const [projectBoard] = useState(createDashboardBoardProjection)
  const { lanes, visibleCards, hasRelativeTimestamps } = projectBoard(
    snapshot.cards,
    snapshot.showIdle === true,
    query,
    filters
  )
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!hasRelativeTimestamps) {
      return
    }
    return installWindowVisibilityInterval({
      run: () => setNow(Date.now()),
      intervalMs: 30_000
    })
  }, [hasRelativeTimestamps])

  useEffect(() => {
    const handleSearchShortcut = (event: KeyboardEvent): void => {
      const platform = getShortcutPlatform()
      const usesPlatformModifier = platform === 'darwin' ? event.metaKey : event.ctrlKey
      if (!usesPlatformModifier || event.altKey || keyTokenFromInput(event, platform) !== 'K') {
        return
      }
      if (
        event.target instanceof Element &&
        event.target.closest('input, textarea, [contenteditable="true"], .xterm')
      ) {
        return
      }
      event.preventDefault()
      searchInputRef.current?.focus()
    }
    document.addEventListener('keydown', handleSearchShortcut)
    return () => document.removeEventListener('keydown', handleSearchShortcut)
  }, [])

  // Resolve open dialogs by paneKey across bucket moves; retain vanished cards until dismissal but clear routing because PTY IDs can be reused.
  const [openedCard, setOpenedCard] = useState<DashboardCard | null>(null)
  const dialogCard = useMemo(() => {
    if (!openedCard) {
      return null
    }
    return (
      snapshot.cards[dashboardCardIndex(snapshot.cards, openedCard.paneKey)] ?? {
        ...openedCard,
        ptyId: null,
        leafId: null
      }
    )
  }, [snapshot.cards, openedCard])
  const dialogWorktreeId = openedCard?.worktreeId ?? null
  useEffect(() => {
    if (dialogWorktreeId === null) {
      return
    }
    onDialogWorktreeChange?.(dialogWorktreeId)
    return () => onDialogWorktreeChange?.(null)
  }, [dialogWorktreeId, onDialogWorktreeChange])
  const handleDialogOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setOpenedCard(null)
    }
  }, [])

  // Relay read acknowledgments through the shared app-wide map; the next snapshot clears unseen.
  const clickAcked = useRef<{ paneKey: string; stateChangedAt: number } | null>(null)
  const handleOpenTerminal = useCallback(
    (card: DashboardCard) => {
      onAckAgent(card.paneKey, 'explicit')
      clickAcked.current = { paneKey: card.paneKey, stateChangedAt: card.stateChangedAt }
      setOpenedCard(card)
    },
    [onAckAgent]
  )
  // Acknowledge state changes while watched so open-dialog cards do not become unseen again.
  useEffect(() => {
    // The click already read the state it opened on; only later changes are watched.
    const clicked = clickAcked.current
    if (
      dialogCard?.unseen &&
      !(
        clicked?.paneKey === dialogCard.paneKey &&
        clicked.stateChangedAt === dialogCard.stateChangedAt
      )
    ) {
      onAckAgent(dialogCard.paneKey, 'view')
    }
  }, [dialogCard?.paneKey, dialogCard?.unseen, dialogCard?.stateChangedAt, onAckAgent])

  return (
    // Pop-outs have no app provider; supply the card tooltip provider in either host.
    <TooltipProvider>
      <div
        className={cn('relative flex flex-col bg-background text-foreground', containerClassName)}
      >
        <div className="@container flex shrink-0 items-center gap-2 border-b border-border px-4 py-2.5">
          <h1 className="text-[13px] font-semibold">{t('dashboardPopout.title', 'Agents')}</h1>
          <span className="text-[11px] text-muted-foreground">
            {t('dashboardPopout.total', '{{count}} total', {
              count: visibleCards.length
            })}
          </span>
          {onClose ? (
            <Badge variant="compactMuted" className="min-w-0 shrink @max-sm:hidden">
              <span className="truncate">
                {t('dashboardPopout.overWorkspace', 'Over your workspace')}
              </span>
            </Badge>
          ) : null}
          {headerActions || onClose ? (
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {onClose ? (
                <span className="mr-1 flex items-center gap-1 text-2xs text-muted-foreground @max-sm:hidden">
                  <ShortcutKeyCombo keys={['Esc']} size="compact" />
                  {t('dashboardPopout.escClose', 'Close')}
                </span>
              ) : null}
              {headerActions}
              {onClose ? (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={t('dashboardPopout.close', 'Close dashboard')}
                  className="rounded-sm p-1 text-muted-foreground opacity-70 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <XIcon className="size-4" />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <AgentDashboardToolbar
          cards={visibleCards}
          filterOptions={snapshot.filterOptions}
          filteredCount={visibleBuckets.reduce(
            (count, bucket) => count + lanes[bucket].indexes.length,
            0
          )}
          query={query}
          onQueryChange={setQuery}
          filters={filters}
          onFiltersChange={saveFilters}
          canClearFilters={activeDashboardFilterCount(chosenFilters) > 0}
          searchInputRef={searchInputRef}
        />
        <div className="scrollbar-sleek flex min-h-0 flex-1 overflow-x-auto p-3">
          {/* Auto margins center the capped board and collapse during horizontal overflow. */}
          <div className="mx-auto flex w-full max-w-[1280px] gap-3">
            {visibleBuckets.map((bucket) => (
              <KanbanColumn
                key={bucket}
                bucket={bucket}
                cards={snapshot.cards}
                lane={lanes[bucket]}
                repoIconsByRepoId={snapshot.repoIconsByRepoId}
                now={now}
                dialogPaneKey={openedCard?.paneKey ?? null}
                onOpenTerminal={handleOpenTerminal}
              />
            ))}
          </div>
        </div>
        <AgentTerminalDialog
          card={dialogCard}
          onOpenChange={handleDialogOpenChange}
          onReveal={onRevealAgent}
          onBrowserForeground={onBrowserForeground}
        />
      </div>
    </TooltipProvider>
  )
}
