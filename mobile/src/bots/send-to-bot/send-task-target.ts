import type { BotTask } from '../../../../src/shared/bots/bot-task-handoff'
import type { ActionableTaskItem } from '../../tasks/mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../../tasks/mobile-tasks-view-state-types'
export type SendTaskTarget = { task: BotTask; title: string }
export function taskItemSendTarget({ provider, source }: ActionableTaskItem): SendTaskTarget {
  const { title, url } = source
  switch (provider) {
    case 'github':
      return { title, task: { provider, url, number: source.number } }
    case 'gitlab': {
      const { number, type: kind } = source
      return { title, task: { provider, kind, url, number } }
    }
    case 'linear':
      return { title, task: { provider, url, identifier: source.identifier } }
    case 'jira':
      return { title, task: { provider, url, identifier: source.key } }
  }
}
type Row = { content: Pick<GitHubProjectRow['content'], 'title' | 'url' | 'number'> }
export function projectRowSendTarget({ content }: Row): SendTaskTarget | null {
  const { title, url, number } = content
  return url && number !== null ? { title, task: { provider: 'github', url, number } } : null
}
