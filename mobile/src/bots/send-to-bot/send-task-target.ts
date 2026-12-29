import type { BotTask } from '#shared/bots/bot-task-handoff'
import type { ActionableTaskItem } from '../../tasks/mobile-tasks-project-workspace-types'
export type SendTaskTarget = { task: BotTask; title: string }
export function taskItemSendTarget({ provider, source }: ActionableTaskItem): SendTaskTarget {
  const { title, url } = source
  switch (provider) {
    case 'github':
      return { title, task: { provider, url, number: source.number } }
    case 'gitlab':
      return { title, task: { provider, kind: source.type, url, number: source.number } }
    case 'gitea':
      return { title, task: { provider, kind: source.type, url, number: source.number } }
    case 'linear':
      return { title, task: { provider, url, identifier: source.identifier } }
    case 'jira':
      return { title, task: { provider, url, identifier: source.key } }
  }
}
