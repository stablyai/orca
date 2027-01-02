import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'

export function navTitle(item: ActionableTaskItem): string {
  switch (item.provider) {
    case 'github':
    case 'gitea':
      return `#${item.source.number}`
    case 'gitlab':
      return `${item.source.type === 'mr' ? '!' : '#'}${item.source.number}`
    case 'linear':
      return item.source.identifier
    case 'jira':
      return item.source.key
  }
}

export function navSubtitle(item: ActionableTaskItem): string {
  switch (item.provider) {
    case 'github':
    case 'gitlab':
    case 'gitea':
      return item.source.repoName
    case 'linear':
      return item.source.team.name
    case 'jira':
      return item.source.project.name || item.source.project.key
  }
}

export function authorOf(item: ActionableTaskItem): string | null {
  return item.provider === 'github' || item.provider === 'gitlab' || item.provider === 'gitea'
    ? item.source.author
    : null
}
