import React from 'react'
import { ChevronDown, ChevronRight, Globe, Trash2, X } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { BrowserWorkspace } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { ORPHAN_WORKTREE_ID } from '../../../../../../shared/terminal/pty/orphan-worktree-id'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { UNATTRIBUTED_REPO_ID } from '../workspace-attribution/merge-snapshot-and-sessions'
import type {
  UnifiedSessionRow,
  UnifiedWorktreeRow
} from '../workspace-attribution/resource-usage-merge-types'
import { MetricPair, ROW_TRAILING_GUTTER_CLS, Sparkline } from './resource-usage-metrics'
import { isResourceSessionActivationKey } from '../session-actions/resource-session-navigation'
import { ChatRows } from './resource-usage-chat-row'
import { firstRuntimePaneTitle } from '../workspace-attribution/resource-session-labels'
import { useAppStore } from '@/store/index'
import { ConnectorAvatar } from '@/components/ConnectorAvatar'

type SessionRowProps = {
  session: UnifiedSessionRow
  worktreeId: string
  onNavigate: (tabId: string, paneKey: string | null) => void
  onKill: (session: UnifiedSessionRow) => void
}

type RuntimePaneTitles = ReturnType<typeof useAppStore.getState>['runtimePaneTitlesByTabId']
const RuntimePaneTitlesContext = React.createContext<RuntimePaneTitles>({})

/** One store selection for every live-titled label; only those labels read it. */
export function RuntimePaneTitlesProvider({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  // oxlint-disable-next-line app-store-performance/no-whole-hot-map-selector -- one selection serves every live-titled label in the open panel; a change re-renders only those labels.
  const titles = useAppStore((s) => s.runtimePaneTitlesByTabId)
  return (
    <RuntimePaneTitlesContext.Provider value={titles}>{children}</RuntimePaneTitlesContext.Provider>
  )
}

/** A label named by a live pane title; a title change re-renders just these labels. */
function LiveTitleLabel({
  tabId,
  fallback
}: {
  tabId: string
  fallback: string
}): React.JSX.Element {
  const liveTitle = firstRuntimePaneTitle(React.useContext(RuntimePaneTitlesContext)[tabId])
  return <>{liveTitle || fallback}</>
}

/** The row's label as shown now, read when an action needs it. */
function currentLabel(session: UnifiedSessionRow): string {
  const tabId = session.liveTitleTabId
  const liveTitle = tabId
    ? firstRuntimePaneTitle(useAppStore.getState().runtimePaneTitlesByTabId[tabId])
    : undefined
  return liveTitle || session.label
}

// The row keeps one element type whether or not its label is live, so a sample never remounts it.
export function SessionRow({
  session,
  worktreeId,
  onNavigate,
  onKill
}: SessionRowProps): React.JSX.Element {
  const t = useTranslate()
  const clickable = session.tabId !== null && session.bound
  const handleClick = (): void => {
    if (clickable && session.tabId) {
      onNavigate(session.tabId, session.paneKey)
    }
  }

  return (
    <div
      className={cn(
        'group/sessrow flex items-center gap-2 pl-10 pr-3 py-1.5',
        clickable && 'cursor-pointer hover:bg-accent/40'
      )}
      onClick={clickable ? handleClick : undefined}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : -1}
      onKeyDown={
        clickable
          ? (e) => {
              if (isResourceSessionActivationKey(e.key)) {
                e.preventDefault()
                handleClick()
              }
            }
          : undefined
      }
      data-worktree-id={worktreeId}
    >
      <span
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          session.bound ? 'bg-emerald-500' : 'bg-muted-foreground/40'
        )}
      />
      <span className="text-[11px] text-muted-foreground truncate min-w-0 flex-1">
        {session.liveTitleTabId ? (
          <LiveTitleLabel tabId={session.liveTitleTabId} fallback={session.label} />
        ) : (
          session.label
        )}
      </span>
      <MetricPair cpu={session.cpu} memory={session.memory} size="small" />
      {/* Reserve the kill gutter for alignment; paired samples are read-only, while bound local rows reveal actions on hover/focus. */}
      <span className={ROW_TRAILING_GUTTER_CLS}>
        {session.readOnly ? null : (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              const label = currentLabel(session)
              onKill(label === session.label ? session : { ...session, label })
            }}
            className={cn(
              'rounded p-0.5 text-muted-foreground transition-opacity hover:bg-destructive/10 hover:text-destructive',
              session.bound &&
                'can-hover:opacity-0 group-hover/sessrow:opacity-100 group-focus-within/sessrow:opacity-100 focus-visible:opacity-100'
            )}
            aria-label={t(
              'auto.components.status.bar.ResourceUsageStatusSegment.fa6d36758d',
              'Kill session {{value0}}',
              { value0: session.sessionId }
            )}
          >
            <X className="size-3" />
          </button>
        )}
      </span>
    </div>
  )
}

function BrowserRow({ browser }: { browser: BrowserWorkspace }): React.JSX.Element {
  const label = browser.title?.trim() || browser.label?.trim() || browser.url
  return (
    <div className="flex items-center gap-2 pl-10 pr-3 py-1.5">
      <Globe className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{label}</span>
      <MetricPair cpu={null} memory={null} size="small" />
      <span className={ROW_TRAILING_GUTTER_CLS} aria-hidden />
    </div>
  )
}

/** Memoized: an unchanged workspace row skips redrawing when another workspace or machine updates. */
export const WorktreeRow = React.memo(function WorktreeRow({
  worktree,
  storeRecord,
  isActive,
  isCollapsed,
  onToggle,
  onNavigate,
  onDelete,
  onKillSession,
  navigateToTab,
  onOpenChat
}: {
  worktree: UnifiedWorktreeRow
  storeRecord: Worktree | null
  isActive: boolean
  isCollapsed: boolean
  onToggle: (worktreeId: string) => void
  onNavigate: (worktreeId: string) => void
  onDelete: (worktreeId: string) => void
  onKillSession: (session: UnifiedSessionRow) => void
  navigateToTab: (tabId: string, paneKey: string | null) => void
  onOpenChat: (worktreeId: string, agentSessionId: string, runtimeHostId?: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const hasResources =
    worktree.sessions.length > 0 ||
    (worktree.chats?.length ?? 0) > 0 ||
    worktree.browsers.length > 0
  // Why: synthetic buckets (orphan/unattributed) have no sidebar target to reveal; real and SSH-resolved worktrees stay navigable.
  const isSynthetic =
    worktree.worktreeId === ORPHAN_WORKTREE_ID || worktree.repoId === UNATTRIBUTED_REPO_ID
  const isNavigable = !isSynthetic && !worktree.teammate
  // Why: Delete needs a sidebar worktree record; hidden for synthetic/SSH-only rows and the active worktree, but the row stays navigable.
  const showWorktreeActions = !isSynthetic && storeRecord !== null && !isActive
  const isMainWorktree = storeRecord?.isMainWorktree ?? false
  const rowLabel = storeRecord?.displayName?.trim() || worktree.worktreeName

  return (
    <div className="border-b border-border/20 last:border-b-0">
      <div className="group/wtrow flex items-center ml-2 transition-colors hover:bg-muted/60">
        {hasResources ? (
          <button
            type="button"
            onClick={() => onToggle(worktree.worktreeId)}
            className="pl-2 py-2 pr-0.5 shrink-0"
            aria-label={
              isCollapsed
                ? t(
                    'auto.components.status.bar.ResourceUsageStatusSegment.c4a8968bdd',
                    'Expand workspace'
                  )
                : t(
                    'auto.components.status.bar.ResourceUsageStatusSegment.bbcd9b7b85',
                    'Collapse workspace'
                  )
            }
          >
            {isCollapsed ? (
              <ChevronRight className="h-3 w-3 text-muted-foreground" />
            ) : (
              <ChevronDown className="h-3 w-3 text-muted-foreground" />
            )}
          </button>
        ) : (
          <span
            className="pl-2 py-2 pr-0.5 shrink-0 w-[calc(0.5rem+0.75rem+0.125rem)]"
            aria-hidden
          />
        )}
        <button
          type="button"
          onClick={() => onNavigate(worktree.worktreeId)}
          aria-label={t(
            'auto.components.status.bar.ResourceUsageStatusSegment.d659d71d2d',
            'Resume workspace {{value0}}',
            { value0: rowLabel }
          )}
          className="flex-1 min-w-0 py-2 pr-2 pl-1 text-left flex items-center gap-1.5"
          disabled={!isNavigable}
        >
          {worktree.teammate && (
            <ConnectorAvatar avatarUrl={null} name={worktree.teammate.name} className="size-4" />
          )}
          <span className="text-xs font-medium truncate">{rowLabel}</span>
          {/* Use execution-host evidence; missing samples also occur during local warm reattach. */}
          {worktree.isRemote && (
            <span className="shrink-0 text-[9px] uppercase tracking-wide text-muted-foreground/70">
              {worktree.hostLabel
                ? `· ${worktree.hostLabel}`
                : t('auto.components.status.bar.ResourceUsageStatusSegment.21cacb16d1', '· remote')}
            </span>
          )}
        </button>
        <div className="flex items-center gap-2 shrink-0 pr-3">
          <div className="relative">
            {/* Why: no-hover devices show the action overlay by default, so the sparkline yields there just like on hover. */}
            <span
              className={cn(
                'block transition-opacity',
                showWorktreeActions &&
                  'group-hover/wtrow:opacity-0 group-hover/wtrow:pointer-events-none group-focus-within/wtrow:opacity-0 group-focus-within/wtrow:pointer-events-none [@media(hover:none)]:opacity-0 [@media(hover:none)]:pointer-events-none'
              )}
              aria-hidden={showWorktreeActions ? undefined : true}
            >
              <Sparkline samples={worktree.history} />
            </span>
            {showWorktreeActions && (
              <div className="absolute inset-0 flex items-center justify-end gap-0.5 can-hover:opacity-0 can-hover:pointer-events-none transition-opacity group-hover/wtrow:opacity-100 group-hover/wtrow:pointer-events-auto group-focus-within/wtrow:opacity-100 group-focus-within/wtrow:pointer-events-auto">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => onDelete(worktree.worktreeId)}
                      disabled={isMainWorktree}
                      aria-label={t(
                        'auto.components.status.bar.ResourceUsageStatusSegment.16bc3c998a',
                        'Delete workspace {{value0}}',
                        { value0: rowLabel }
                      )}
                      className={cn(
                        'p-0.5 rounded text-muted-foreground transition-colors',
                        isMainWorktree
                          ? 'opacity-40 cursor-not-allowed'
                          : 'hover:bg-destructive/10 hover:text-destructive'
                      )}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="top"
                    sideOffset={4}
                    className="z-[70] max-w-[200px] text-pretty"
                  >
                    {isMainWorktree
                      ? t(
                          'auto.components.status.bar.ResourceUsageStatusSegment.946724a70a',
                          'The main workspace cannot be deleted.'
                        )
                      : t(
                          'auto.components.status.bar.ResourceUsageStatusSegment.a82253b458',
                          'Delete workspace.'
                        )}
                  </TooltipContent>
                </Tooltip>
              </div>
            )}
          </div>
          <MetricPair cpu={worktree.cpu} memory={worktree.memory} />
          <span className={ROW_TRAILING_GUTTER_CLS} aria-hidden />
        </div>
      </div>

      {!isCollapsed && worktree.chats && (
        <ChatRows
          chats={worktree.chats}
          worktreeId={worktree.worktreeId}
          runtimeHostId={worktree.runtimeHostId}
          unplaced={worktree.unplaced}
          onOpenChat={onOpenChat}
        />
      )}
      {!isCollapsed &&
        worktree.sessions.map((session) => (
          <SessionRow
            key={session.sessionId}
            session={session}
            worktreeId={worktree.worktreeId}
            onNavigate={navigateToTab}
            onKill={onKillSession}
          />
        ))}
      {!isCollapsed &&
        worktree.browsers.map((browser) => <BrowserRow key={browser.id} browser={browser} />)}
    </div>
  )
})
