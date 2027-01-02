import React, { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Users } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useWorktreeMap } from '../../../../store/slices/worktrees/listing/use-worktree-catalog'
import type {
  UnifiedProjectGroup,
  UnifiedSessionRow,
  UnifiedWorktreeRow
} from '../workspace-attribution/resource-usage-merge-types'
import { MetricPair, RESOURCE_ROW_CLS, ResourceRowLead } from './resource-usage-metrics'
import { resourceProjectGroupLabel } from './resource-project-group-label'
import { cn } from '@/lib/class-names'
import { RuntimePaneTitlesProvider, WorktreeRow } from './resource-usage-session-rows'
import { sortProjectGroups, sortWorktrees, type SortOption } from './resource-row-sort'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostStructuredAgentsVersion } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'

export type { SortOption } from './resource-row-sort'

type ProjectRowsProps = {
  activeWorktreeId: string | null
  collapsedWorktrees: Set<string>
  worktreeById: ReturnType<typeof useWorktreeMap>
  toggleWorktree: (worktreeId: string) => void
  navigateToWorktree: (worktreeId: string) => void
  onDelete: (worktreeId: string) => void
  onKillSession: (session: UnifiedSessionRow) => void
  navigateToTab: (tabId: string, paneKey: string | null) => void
  onOpenChat: (worktreeId: string, agentSessionId: string, runtimeHostId?: string) => void
}

/** Memoized: an unchanged project skips reconciling its rows when another project or machine updates. */
const ProjectRows = React.memo(function ProjectRows({
  group,
  activeWorktreeId,
  collapsedWorktrees,
  worktreeById,
  toggleWorktree,
  navigateToWorktree,
  onDelete,
  onKillSession,
  navigateToTab,
  onOpenChat,
  level
}: ProjectRowsProps & { group: UnifiedProjectGroup; level: number }): React.JSX.Element {
  return (
    <>
      {group.worktrees.map((wt) => (
        <WorktreeRow
          key={wt.worktreeId}
          worktree={wt}
          level={level}
          storeRecord={worktreeById.get(wt.worktreeId) ?? null}
          isActive={wt.worktreeId === activeWorktreeId}
          isCollapsed={collapsedWorktrees.has(wt.worktreeId)}
          onToggle={toggleWorktree}
          onNavigate={navigateToWorktree}
          onDelete={onDelete}
          onKillSession={onKillSession}
          navigateToTab={navigateToTab}
          onOpenChat={onOpenChat}
        />
      ))}
    </>
  )
})

export function ResourceTree({
  repos,
  sortOption,
  collapsedRepos,
  toggleRepo,
  collapsedWorktrees,
  activeWorktreeId,
  toggleWorktree,
  navigateToWorktree,
  navigateToTab,
  onDelete,
  onKillSession,
  onOpenChat
}: {
  repos: UnifiedProjectGroup[]
  sortOption: SortOption
  collapsedRepos: Set<string>
  toggleRepo: (repoId: string) => void
  collapsedWorktrees: Set<string>
  activeWorktreeId: string | null
  toggleWorktree: (worktreeId: string) => void
  navigateToWorktree: (worktreeId: string) => void
  navigateToTab: (tabId: string, paneKey: string | null) => void
  onDelete: (worktreeId: string) => void
  onKillSession: (session: UnifiedSessionRow) => void
  onOpenChat: (worktreeId: string, agentSessionId: string, runtimeHostId?: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const worktreeById = useWorktreeMap()
  const agentsVersion = useHostStructuredAgentsVersion()
  const nameSortAgentsVersion = sortOption === 'name' ? agentsVersion : 0

  // The merge keeps an unchanged group's object, so its sorted copy is reused.
  const [sortedGroups] = useState(
    () =>
      new WeakMap<
        UnifiedProjectGroup,
        { sortOption: SortOption; agentsVersion: number; sorted: UnifiedProjectGroup }
      >()
  )
  const sortedRepos = useMemo(
    () =>
      sortProjectGroups(repos, sortOption, t).map((repo) => {
        const cached = sortedGroups.get(repo)
        if (cached?.sortOption === sortOption && cached.agentsVersion === nameSortAgentsVersion) {
          return cached.sorted
        }
        const sorted = { ...repo, worktrees: sortWorktrees(repo.worktrees, sortOption) }
        sortedGroups.set(repo, { sortOption, agentsVersion: nameSortAgentsVersion, sorted })
        return sorted
      }),
    [repos, sortOption, nameSortAgentsVersion, sortedGroups, t]
  )

  const rowProps: ProjectRowsProps = {
    activeWorktreeId,
    collapsedWorktrees,
    worktreeById,
    toggleWorktree,
    navigateToWorktree,
    onDelete,
    onKillSession,
    navigateToTab,
    onOpenChat
  }

  // One project shows no header. Its rows keep the same parents either way, so a paired project
  // appearing or leaving never remounts them.
  const showHeaders = sortedRepos.length > 1
  return (
    <RuntimePaneTitlesProvider>
      {sortedRepos.map((group) => {
        const repoCollapsed = showHeaders && collapsedRepos.has(group.repoId)
        const label = resourceProjectGroupLabel(group.repoName, t)
        return (
          <div key={group.repoId}>
            {showHeaders && (
              <div
                className={cn(RESOURCE_ROW_CLS, 'cursor-pointer')}
                onClick={() => toggleRepo(group.repoId)}
                title={group.repoName}
              >
                <ResourceRowLead
                  level={0}
                  icon={
                    <button
                      type="button"
                      className="-m-1 flex p-1"
                      aria-expanded={!repoCollapsed}
                      aria-label={
                        repoCollapsed
                          ? t(
                              'auto.components.status.bar.ResourceUsageStatusSegment.b12e31dfcb',
                              'Expand repo'
                            )
                          : t(
                              'auto.components.status.bar.ResourceUsageStatusSegment.73a3fd68a9',
                              'Collapse repo'
                            )
                      }
                    >
                      {repoCollapsed ? (
                        <ChevronRight className="size-3" />
                      ) : (
                        <ChevronDown className="size-3" />
                      )}
                    </button>
                  }
                >
                  <span className="min-w-0 truncate font-medium">{label}</span>
                  {label !== group.repoName && (
                    <span className="shrink-0 text-muted-foreground">{group.repoName}</span>
                  )}
                  {group.hasRemoteChildren && (
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      {t(
                        'auto.components.status.bar.ResourceUsageStatusSegment.21cacb16d1',
                        '· remote'
                      )}
                    </span>
                  )}
                </ResourceRowLead>
                <MetricPair cpu={group.cpu} memory={group.memory} />
              </div>
            )}
            {!repoCollapsed && (
              <ProjectRows group={group} level={showHeaders ? 1 : 0} {...rowProps} />
            )}
          </div>
        )
      })}
    </RuntimePaneTitlesProvider>
  )
}

/** Teammates' groups on this machine, after the owner's projects: a people header with no totals or
 *  chevron, so it never reads as a project, then each teammate drawn as the owner's own rows are. */
export function TeammateSection({
  teammates,
  sortOption,
  collapsedWorktrees,
  toggleWorktree,
  onKillSession,
  onOpenChat
}: {
  teammates: UnifiedWorktreeRow[]
  sortOption: SortOption
  collapsedWorktrees: Set<string>
  toggleWorktree: (worktreeId: string) => void
  onKillSession: (session: UnifiedSessionRow) => void
  onOpenChat: (worktreeId: string, agentSessionId: string, runtimeHostId?: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const agentsVersion = useHostStructuredAgentsVersion()
  const nameSortAgentsVersion = sortOption === 'name' ? agentsVersion : 0
  const sorted = useMemo(
    () => recomputeOn([nameSortAgentsVersion], () => sortWorktrees(teammates, sortOption)),
    [teammates, sortOption, nameSortAgentsVersion]
  )
  return (
    <div className="border-t border-border">
      <div className="flex items-center gap-1.5 px-3 pt-2.5 pb-1 text-xs text-muted-foreground">
        <Users className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">
          {t('resourceManager.sharedWithTeammates', 'Shared with teammates')}
        </span>
      </div>
      {sorted.map((teammate) => (
        <WorktreeRow
          key={teammate.worktreeId}
          worktree={teammate}
          level={0}
          storeRecord={null}
          isActive={false}
          isCollapsed={collapsedWorktrees.has(teammate.worktreeId)}
          onToggle={toggleWorktree}
          onNavigate={IGNORE}
          onDelete={IGNORE}
          onKillSession={onKillSession}
          navigateToTab={IGNORE}
          onOpenChat={onOpenChat}
        />
      ))}
    </div>
  )
}

const IGNORE = (): void => {}
