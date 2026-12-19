import React from 'react'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import { isRepoSearchQueryTooLarge, searchRepos } from '@/lib/workspace/catalog/repo-search'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { projectHostCountLabel } from '../../host-picker/project-host-count-label'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { TaskProjectPickerGroup } from '../../../../../shared/work-items/task-repo-selection'
import {
  getSelectedTaskProjectSource,
  hasMultipleTaskProjectHostsInGroup
} from './task-project-source-combobox-model'

export type TaskProjectSourceStatus = {
  label: string
  title?: string
  disabled?: boolean
}

export function getTaskProjectDetail(
  group: TaskProjectPickerGroup,
  selected: ReadonlySet<string>,
  showHostLabels: boolean,
  getRepoHostLabel?: (repo: Repo) => string | null | undefined,
  t?: Translate
): string {
  const selectedSource = getSelectedTaskProjectSource(group, selected)
  const hostLabel = showHostLabels ? getRepoHostLabel?.(selectedSource)?.trim() : ''
  if (hasMultipleTaskProjectHostsInGroup(group)) {
    const hostCount = projectHostCountLabel(group.sources.length, t)
    return hostLabel ? `${hostLabel} · ${hostCount}` : hostCount
  }
  return hostLabel ? `${hostLabel} · ${selectedSource.path}` : selectedSource.path
}

export function getTaskSourceDetail(repo: Repo, status?: TaskProjectSourceStatus | null): string {
  return status?.label ? `${repo.path} · ${status.label}` : repo.path
}

export function filterTaskProjectPickerGroups(
  groups: readonly TaskProjectPickerGroup[],
  query: string
): readonly TaskProjectPickerGroup[] {
  if (isRepoSearchQueryTooLarge(query)) {
    return []
  }
  const trimmed = query.trim()
  if (!trimmed) {
    return groups
  }
  return groups.filter((group) => searchRepos(group.sources, trimmed).length > 0)
}

type TaskProjectSourceIneligibleFoldersProps = {
  groups: readonly TaskProjectPickerGroup[]
  hasEligibleGroups: boolean
}

export function TaskProjectSourceIneligibleFolders({
  groups,
  hasEligibleGroups
}: TaskProjectSourceIneligibleFoldersProps): React.JSX.Element | null {
  const t = useTranslate()
  if (groups.length === 0) {
    return null
  }
  const folderNoTaskSourceNotice = t(
    'auto.components.task.project.source.combobox.folderProjectNoTaskSource',
    'Folder project — no task source. Add nested repos or convert to a Multi-Repo Project.'
  )
  return (
    <div className={cn(hasEligibleGroups && 'border-t border-border')}>
      {groups.map((group) => (
        <div
          key={group.projectKey}
          aria-disabled="true"
          title={`${group.repo.path} — ${folderNoTaskSourceNotice}`}
          className="flex cursor-not-allowed items-start gap-2 px-3 py-1.5 text-left text-xs opacity-65"
        >
          <span className="size-3 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <span className="inline-flex items-center gap-1.5 text-xs">
              <RepoBadgeLabel
                name={group.repo.displayName}
                color={group.repo.badgeColor}
                repo={group.repo}
                className="max-w-full"
              />
            </span>
            <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">
              {folderNoTaskSourceNotice}
            </p>
          </div>
        </div>
      ))}
    </div>
  )
}
