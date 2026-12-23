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
  return item.provider === 'github' || item.provider === 'gitlab' || item.provider === 'gitea'
    ? item.source.repoName
    : item.subtitle
}

export function authorOf(item: ActionableTaskItem): string | null {
  return item.provider === 'github' || item.provider === 'gitlab' || item.provider === 'gitea'
    ? item.source.author
    : null
}
