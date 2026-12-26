import type { BotTask } from '../../../../src/shared/bots/bot-task-handoff'
import type { ActionableTaskItem } from '../../tasks/mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../../tasks/mobile-tasks-view-state-types'

/** `title` is shown in the picker only; the bot reads the task itself from its link. */
export type SendTaskTarget = { task: BotTask; title: string }

export function taskItemSendTarget(item: ActionableTaskItem): SendTaskTarget {
  const { title } = item.source
  switch (item.provider) {
    case 'github':
      return {
        title,
        task: { provider: 'github', url: item.source.url, number: item.source.number }
      }
    case 'gitlab': {
      const { url, number, type: kind } = item.source
      return { title, task: { provider: 'gitlab', kind, url, number } }
    }
    case 'linear':
      return {
        title,
        task: { provider: 'linear', url: item.source.url, identifier: item.source.identifier }
      }
    case 'jira':
      return {
        title,
        task: { provider: 'jira', url: item.source.url, identifier: item.source.key }
      }
  }
}

/** Null for a draft, which has no link to send. */
export function projectRowSendTarget({
  content
}: Pick<GitHubProjectRow, 'content'>): SendTaskTarget | null {
  const { title, url, number } = content
  return url && number !== null ? { title, task: { provider: 'github', url, number } } : null
}
