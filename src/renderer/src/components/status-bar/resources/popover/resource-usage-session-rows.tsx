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
import {
  MetricPair,
  RESOURCE_ROW_CLS,
  ROW_ACTION_BUTTON_CLS,
  ResourceRowLead
} from './resource-usage-metrics'
import { isResourceSessionActivationKey } from '../session-actions/resource-session-navigation'
import { ChatRows } from './resource-usage-chat-row'
import { firstRuntimePaneTitle } from '../workspace-attribution/resource-session-labels'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { ConnectorAvatar } from '@/components/ConnectorAvatar'
import { readLiveRuntimePaneTitles } from '@/store/keyed-subscriptions/live-tab-title-store'
import { useLiveRuntimePaneTitles } from '@/store/keyed-subscriptions/use-keyed-store-hooks'

type SessionRowProps = {
  session: UnifiedSessionRow
  worktreeId: string
  level: number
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
  const titles = useAppStoreKey('runtimePaneTitlesByTabId')
  return (
    <RuntimePaneTitlesContext.Provider value={titles}>{children}</RuntimePaneTitlesContext.Provider>
  )
}

const ROW_NAME_CLS = 'min-w-0 flex-1 truncate'

/** A label named by a live pane title; a title change re-renders just these labels. */
function LiveTitleLabel({
  tabId,
  fallback
}: {
  tabId: string
  fallback: string
}): React.JSX.Element {
  const baseline = React.useContext(RuntimePaneTitlesContext)[tabId]
  const liveTitles = useLiveRuntimePaneTitles(tabId, baseline)
  const label = firstRuntimePaneTitle(liveTitles) || fallback
  return (
    <span className={ROW_NAME_CLS} title={label}>
      {label}
    </span>
  )
}

/** The row's label as shown now, read when an action needs it. */
function currentLabel(session: UnifiedSessionRow): string {
  const tabId = session.liveTitleTabId
  const liveTitle = tabId
    ? firstRuntimePaneTitle(
        readLiveRuntimePaneTitles(useAppStore.getState().runtimePaneTitlesByTabId, tabId)
      )
    : undefined
  return liveTitle || session.label
}

// The row keeps one element type whether or not its label is live, so a sample never remounts it.
export function SessionRow({
  session,
  worktreeId,
  level,
  onNavigate,
  onKill
}: SessionRowProps): React.JSX.Element {
  const clickable = session.tabId !== null && session.bound
  const handleClick = (): void => {
    if (clickable && session.tabId) {
      onNavigate(session.tabId, session.paneKey)
    }
  }

  return (
    <div
      className={cn(RESOURCE_ROW_CLS, clickable && 'cursor-pointer')}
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
      <ResourceRowLead
        level={level}
        icon={
          <span
            className={cn(
              'size-1.5 rounded-full',
              session.bound ? 'bg-status-success' : 'bg-muted-foreground/40'
            )}
          />
        }
      >
        {session.liveTitleTabId ? (
          <LiveTitleLabel tabId={session.liveTitleTabId} fallback={session.label} />
        ) : (
          <span className={ROW_NAME_CLS} title={session.label}>
            {session.label}
          </span>
        )}
      </ResourceRowLead>
      <MetricPair
        cpu={session.cpu}
        memory={session.memory}
        secondary
        action={
          session.readOnly ? undefined : session.liveTitleTabId ? (
            <LiveTitleKillButton tabId={session.liveTitleTabId} session={session} onKill={onKill} />
          ) : (
            <SessionKillButton name={session.label} session={session} onKill={onKill} />
          )
        }
      />
    </div>
  )
}

/** The row's × over its CPU cell; named after the row as drawn, so it reads "End zsh". */
function SessionKillButton({
  name,
  session,
  onKill
}: {
  name: string
  session: UnifiedSessionRow
  onKill: (session: UnifiedSessionRow) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('resourceManager.pty.endNamed', 'End {{terminal}}', { terminal: name })
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          // Why: the clickable row turns Enter/Space into navigation; the × must handle its own keys.
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            const current = currentLabel(session)
            onKill(current === session.label ? session : { ...session, label: current })
          }}
          className={ROW_ACTION_BUTTON_CLS}
          aria-label={label}
        >
          <X className="size-3" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="z-[70]">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** Only live-titled rows read the title map, so other rows skip title churn. */
function LiveTitleKillButton({
  tabId,
  session,
  onKill
}: {
  tabId: string
  session: UnifiedSessionRow
  onKill: (session: UnifiedSessionRow) => void
}): React.JSX.Element {
  const liveTitle = firstRuntimePaneTitle(React.useContext(RuntimePaneTitlesContext)[tabId])
  return <SessionKillButton name={liveTitle || session.label} session={session} onKill={onKill} />
}

function BrowserRow({
  browser,
  level
}: {
  browser: BrowserWorkspace
  level: number
}): React.JSX.Element {
  const label = browser.title?.trim() || browser.label?.trim() || browser.url
  return (
    <div className={RESOURCE_ROW_CLS} title={label}>
      <ResourceRowLead level={level} icon={<Globe className="size-3" aria-hidden />}>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{label}</span>
      </ResourceRowLead>
      <MetricPair cpu={null} memory={null} />
    </div>
  )
}

/** Memoized: an unchanged workspace row skips redrawing when another workspace or machine updates. */
export const WorktreeRow = React.memo(function WorktreeRow({
  worktree,
  level,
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
  /** 0 when the popover lists one project and shows no project rows. */
  level: number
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
    <div>
      <div className={RESOURCE_ROW_CLS}>
        <ResourceRowLead
          level={level}
          icon={
            hasResources ? (
              <button
                type="button"
                onClick={() => onToggle(worktree.worktreeId)}
                className="-m-1 flex p-1"
                aria-expanded={!isCollapsed}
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
                  <ChevronRight className="size-3" />
                ) : (
                  <ChevronDown className="size-3" />
                )}
              </button>
            ) : null
          }
        >
          <button
            type="button"
            onClick={() => onNavigate(worktree.worktreeId)}
            aria-label={t(
              'auto.components.status.bar.ResourceUsageStatusSegment.d659d71d2d',
              'Resume workspace {{value0}}',
              { value0: rowLabel }
            )}
            title={rowLabel}
            className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:underline disabled:cursor-default"
            disabled={!isNavigable}
          >
            <span className="truncate font-medium">
              {worktree.teammate && (
                <ConnectorAvatar
                  avatarUrl={null}
                  name={worktree.teammate.name}
                  className="mr-1.5 inline-flex size-4 align-text-bottom"
                />
              )}
              {rowLabel}
            </span>
            {/* Use execution-host evidence; missing samples also occur during local warm reattach. */}
            {worktree.isRemote && (
              <span className="shrink-0 text-2xs text-muted-foreground">
                {worktree.hostLabel
                  ? `· ${worktree.hostLabel}`
                  : t(
                      'auto.components.status.bar.ResourceUsageStatusSegment.21cacb16d1',
                      '· remote'
                    )}
              </span>
            )}
          </button>
        </ResourceRowLead>
        <MetricPair
          cpu={worktree.cpu}
          memory={worktree.memory}
          action={
            showWorktreeActions ? (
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
                    className={ROW_ACTION_BUTTON_CLS}
                  >
                    <Trash2 className="size-3" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4} className="z-[70] max-w-[200px]">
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
            ) : undefined
          }
        />
      </div>

      {!isCollapsed && worktree.chats && (
        <ChatRows
          chats={worktree.chats}
          worktreeId={worktree.worktreeId}
          runtimeHostId={worktree.runtimeHostId}
          unplaced={worktree.unplaced}
          level={level + 1}
          onOpenChat={onOpenChat}
        />
      )}
      {!isCollapsed &&
        worktree.sessions.map((session) => (
          <SessionRow
            key={session.sessionId}
            session={session}
            worktreeId={worktree.worktreeId}
            level={level + 1}
            onNavigate={navigateToTab}
            onKill={onKillSession}
          />
        ))}
      {!isCollapsed &&
        worktree.browsers.map((browser) => (
          <BrowserRow key={browser.id} browser={browser} level={level + 1} />
        ))}
    </div>
  )
})
