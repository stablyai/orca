import { resolveRepoBadgeColor } from '../../../../src/shared/repository/appearance/repo-badge-color'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  getHostContextLabel,
  type HostContextLabelSources
} from '../../../../src/shared/worktree/row-display/host-context-labels'
import { translate, type Translate } from '../../i18n/mobile-i18n'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'

export function repositoryCount(count: number, t: Translate = translate): string {
  return t('tasks.repositories.count', '{{count}} repositories', {
    count,
    defaultValue_one: '{{count}} repository'
  })
}

export function buildPartialRepositoryNotice(
  failedCount: number,
  totalCount: number,
  t: Translate = translate
): string {
  return t(
    'tasks.repositories.partialLoadFailed',
    '{{failed}} of {{count}} repositories failed to load.',
    {
      failed: failedCount,
      count: totalCount,
      defaultValue_one: '{{failed}} of {{count}} repository failed to load.'
    }
  )
}

// Name hosts only for mixed-source lists; SSH repos retain bare paths because no target labels are available here.
export function getTaskRepoDetail(
  repo: RepoSummary,
  sources: HostContextLabelSources | null
): string {
  const hostId = getRepoExecutionHostId(repo)
  if (!sources || parseExecutionHostId(hostId)?.kind === 'ssh') {
    return repo.path
  }
  return `${getHostContextLabel(hostId, sources)} · ${repo.path}`
}

export function getRepoBadgeColor(repo: RepoSummary | undefined): string {
  return resolveRepoBadgeColor(repo?.badgeColor)
}

export function setupSourceLabel(
  source: string | null | undefined,
  t: Translate = translate
): string {
  if (source === 'orca.yaml') {
    return 'orca.yaml'
  }
  if (source === 'legacy') {
    return t('tasks.repositories.localHooks', 'local hooks')
  }
  return t('tasks.repositories.repositoryHooks', 'repository hooks')
}

/** What the Repository sort groups a task under: its repository, or its tracker's own team or project. */
export function taskProject(
  item: TaskItem,
  reposById: ReadonlyMap<string, RepoSummary>
): { key: string; label: string } {
  switch (item.provider) {
    case 'github':
    case 'gitlab':
    case 'gitea': {
      const { repoId, repoName } = item.source
      return { key: repoId, label: reposById.get(repoId)?.displayName ?? repoName }
    }
    case 'gitlabTodo':
      return { key: item.source.projectPath, label: item.source.projectPath }
    case 'jira': {
      const { project, siteId } = item.source
      // Site-qualify Jira project ids because separate Jira sites reuse numeric ids (e.g. 10000).
      return {
        key: siteId ? `${siteId}:${project.id}` : project.id,
        label: project.name || project.key
      }
    }
    case 'linear':
      return { key: item.source.team.id, label: item.source.team.name }
  }
}
