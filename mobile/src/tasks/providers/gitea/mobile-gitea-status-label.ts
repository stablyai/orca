import { translate, type Translate } from '../../../i18n/mobile-i18n'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import type { GiteaTaskWorkItem } from '../../mobile-tasks-provider-detail-types'

// Same keys as gitHubStatusLabel; item.status keeps English and rows translate at render.
export function giteaStatusLabel(
  item: Pick<GiteaTaskWorkItem, 'type' | 'state' | 'draft'>,
  t: Translate = translate
): string {
  if (item.type === 'pr' && item.state === 'merged') {
    return t('tasks.options.mergedState', 'Merged')
  }
  if (item.type === 'pr' && item.draft && item.state === 'open') {
    return t('tasks.row.draft', 'Draft')
  }
  return item.state === 'closed'
    ? t('tasks.options.closedState', 'Closed')
    : t('tasks.options.openState', 'Open')
}

/** taskStatusLabel's tail: Gitea translates at render, Jira/Linear show their stored status. */
export function giteaOrStoredStatusLabel(item: TaskItem, t: Translate = translate): string {
  return item.provider === 'gitea' ? giteaStatusLabel(item.source, t) : item.status
}
