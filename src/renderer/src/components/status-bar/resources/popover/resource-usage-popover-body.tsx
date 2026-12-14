import React, { type Dispatch, type SetStateAction } from 'react'
import { ArrowDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { MemorySnapshot } from '../../../../../../shared/diagnostics/process-stats-types'
import type {
  UnifiedProjectGroup,
  UnifiedWorktreeRow,
  UnifiedSessionRow
} from '../workspace-attribution/resource-usage-merge-types'
import type { SortOption } from './resource-usage-resource-tree'
import { ResourceTree, TeammateSection } from './resource-usage-resource-tree'
import {
  AppSection,
  CPU_COLUMN_CLS,
  MEM_COLUMN_CLS,
  METRIC_COLUMNS_CLS,
  RESOURCE_LIST_CLS
} from './resource-usage-metrics'
import type { getResourceMemoryMetricCopy } from './resource-memory-metric-copy'
import { BrowserProcessesRow, SharedAgentProcessesRow } from './resource-usage-chat-row'

export function renderResourceUsagePopoverBody(
  {
    setPopoverBodyNode,
    unifiedRepos,
    teammateRows,
    resourceSnapshot,
    memoryUnavailable,
    sortOption,
    setSortOption,
    memoryMetricCopy,
    collapsedRepos,
    toggleRepo,
    collapsedWorktrees,
    activeWorktreeId,
    toggleWorktree,
    navigateToWorktree,
    navigateToTab,
    openChat,
    sharedAgentUsage,
    deleteWorktree,
    handleKillSession,
    appCollapsed,
    setAppCollapsed,
    daemonUnreachable,
    hostRecovery = null
  }: {
    setPopoverBodyNode: (node: HTMLDivElement | null) => void
    unifiedRepos: UnifiedProjectGroup[]
    teammateRows: UnifiedWorktreeRow[] | null
    resourceSnapshot: MemorySnapshot | null
    memoryUnavailable: boolean
    sortOption: SortOption
    setSortOption: Dispatch<SetStateAction<SortOption>>
    memoryMetricCopy: ReturnType<typeof getResourceMemoryMetricCopy>
    collapsedRepos: Set<string>
    toggleRepo: (repoId: string) => void
    collapsedWorktrees: Set<string>
    activeWorktreeId: string | null
    toggleWorktree: (worktreeId: string) => void
    navigateToWorktree: (worktreeId: string) => void
    navigateToTab: (tabId: string, paneKey: string | null) => void
    openChat: (worktreeId: string, agentSessionId: string, runtimeHostId?: string) => void
    sharedAgentUsage: { cpu: number; memory: number } | null
    deleteWorktree: (worktreeId: string) => void
    handleKillSession: (session: UnifiedSessionRow) => void
    appCollapsed: boolean
    setAppCollapsed: Dispatch<SetStateAction<boolean>>
    daemonUnreachable: boolean
    /** The shown server can't be sampled; this takes the list's place. */
    hostRecovery?: React.ReactNode
  },
  t: Translate = translate
): React.JSX.Element {
  const browserProcesses =
    resourceSnapshot?.browserProcesses &&
    (resourceSnapshot.browserProcesses.memory > 0 || resourceSnapshot.browserProcesses.cpu > 0)
      ? resourceSnapshot.browserProcesses
      : null
  const listsNothing =
    unifiedRepos.length === 0 &&
    sharedAgentUsage === null &&
    browserProcesses === null &&
    !teammateRows
  const unattributedTerminalCount = resourceSnapshot?.unattributedTerminalCount ?? 0
  return (
    <div
      ref={setPopoverBodyNode}
      tabIndex={-1}
      className="flex min-h-8 flex-1 flex-col outline-none"
    >
      {(unifiedRepos.length > 0 || resourceSnapshot || hostRecovery) && (
        <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border px-3 text-2xs text-muted-foreground">
          <div className="flex min-w-0 flex-1">
            <SortHeaderButton
              active={sortOption === 'name'}
              onClick={() => setSortOption('name')}
              label={t('auto.components.status.bar.ResourceUsageStatusSegment.2aa2de6cb9', 'Name')}
              arrowFirst={false}
            />
          </div>
          <div className={METRIC_COLUMNS_CLS}>
            <SortHeaderButton
              className={CPU_COLUMN_CLS}
              active={sortOption === 'cpu'}
              onClick={() => setSortOption('cpu')}
              label={t('auto.components.status.bar.ResourceUsageStatusSegment.298f4be7f2', 'CPU')}
            />
            <SortHeaderButton
              className={MEM_COLUMN_CLS}
              active={sortOption === 'memory'}
              onClick={() => setSortOption('memory')}
              label={memoryMetricCopy.columnLabel}
            />
          </div>
        </div>
      )}

      {hostRecovery}
      <div className={cn('min-h-0 flex-1', RESOURCE_LIST_CLS)}>
        {unifiedRepos.length > 0 && (
          <ResourceTree
            repos={unifiedRepos}
            sortOption={sortOption}
            collapsedRepos={collapsedRepos}
            toggleRepo={toggleRepo}
            collapsedWorktrees={collapsedWorktrees}
            activeWorktreeId={activeWorktreeId}
            toggleWorktree={toggleWorktree}
            navigateToWorktree={navigateToWorktree}
            navigateToTab={navigateToTab}
            onDelete={deleteWorktree}
            onKillSession={handleKillSession}
            onOpenChat={openChat}
          />
        )}
        {sharedAgentUsage && <SharedAgentProcessesRow usage={sharedAgentUsage} />}
        {teammateRows && (
          <TeammateSection
            teammates={teammateRows}
            sortOption={sortOption}
            collapsedWorktrees={collapsedWorktrees}
            toggleWorktree={toggleWorktree}
            onKillSession={handleKillSession}
            onOpenChat={openChat}
          />
        )}
        {browserProcesses && <BrowserProcessesRow usage={browserProcesses} />}

        {resourceSnapshot && (
          <AppSection
            app={resourceSnapshot.app}
            isCollapsed={appCollapsed}
            onToggle={() => setAppCollapsed((v) => !v)}
          />
        )}

        {/* Why: after the always-present Orca row, on the text edge, so it reads as a note rather than a row. */}
        {listsNothing && resourceSnapshot && (
          <p className="px-2 py-1.5 text-2xs text-muted-foreground">
            {t('resourceManager.noWorkspacesRunning', 'No workspaces or agents running')}
          </p>
        )}

        {!resourceSnapshot && !daemonUnreachable && !hostRecovery && (
          <div
            role="status"
            className="flex h-7 shrink-0 items-center px-2 text-xs text-muted-foreground"
          >
            {memoryUnavailable
              ? t('resourceManager.memoryUnavailable', 'Memory unavailable')
              : t('auto.components.status.bar.ResourceUsageStatusSegment.888dad8c55', 'Loading…')}
          </div>
        )}
      </div>

      {unattributedTerminalCount > 0 && !hostRecovery && (
        <div
          role="region"
          aria-label={t('resourceManager.unmeasuredTerminals', 'Unmeasured terminals')}
          className="shrink-0 px-3 py-1.5 text-2xs text-muted-foreground tabular-nums"
        >
          <p className="truncate">{formatUnmeasuredTerminals(unattributedTerminalCount, t)}</p>
        </div>
      )}
    </div>
  )
}

function formatUnmeasuredTerminals(count: number, t: Translate): string {
  return t('resourceManager.terminalsNotMeasured', '{{count}} terminals not measured', {
    count,
    defaultValue_one: '{{count}} terminal not measured'
  })
}

/** A sortable column label; the sorted column shows a down arrow rather than bold text. */
function SortHeaderButton({
  active,
  onClick,
  label,
  className,
  arrowFirst = true
}: {
  active: boolean
  onClick: () => void
  label: string
  className?: string
  arrowFirst?: boolean
}): React.JSX.Element {
  const arrow = active ? <ArrowDown className="size-3 shrink-0" aria-hidden /> : null
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-0.5 transition-colors hover:text-foreground',
        arrowFirst && 'justify-end',
        active && 'text-foreground',
        className
      )}
      aria-pressed={active}
    >
      {arrowFirst && arrow}
      {label}
      {!arrowFirst && arrow}
    </button>
  )
}
