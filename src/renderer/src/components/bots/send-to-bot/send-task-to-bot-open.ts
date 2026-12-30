// The task Send to bot is open for. The flow is mounted once, outside the task's row or page, so a
// list refresh never closes it.
import { useSyncExternalStore } from 'react'
import type { BotTask } from '#shared/bots/bot-task-handoff'
import { createListenerSet } from '#shared/collections/listener-set'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import type { JiraIssue } from '#shared/jira/jira-types'
import type { LinearIssue } from '#shared/linear/issue-types'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'

export type SendTaskToBotTarget = {
  task: BotTask
  /** Shown in the picker only; the bot reads the task itself from its link. */
  title: string
  surface: EventProps<'bot_task_sent'>['surface']
}

export const githubSendTarget = (
  { url, number, title }: Pick<GitHubWorkItem, 'url' | 'number' | 'title'>,
  surface: SendTaskToBotTarget['surface']
): SendTaskToBotTarget => ({ task: { provider: 'github', url, number }, title, surface })

export const gitlabSendTarget = (
  { type, url, number, title }: Pick<GitLabWorkItem, 'type' | 'url' | 'number' | 'title'>,
  surface: SendTaskToBotTarget['surface']
): SendTaskToBotTarget => ({
  task: { provider: 'gitlab', kind: type, url, number },
  title,
  surface
})

export const linearSendTarget = (
  { url, identifier, title }: Pick<LinearIssue, 'url' | 'identifier' | 'title'>,
  surface: SendTaskToBotTarget['surface']
): SendTaskToBotTarget => ({ task: { provider: 'linear', url, identifier }, title, surface })

export const jiraSendTarget = (
  { url, key, title }: Pick<JiraIssue, 'url' | 'key' | 'title'>,
  surface: SendTaskToBotTarget['surface']
): SendTaskToBotTarget => ({ task: { provider: 'jira', url, identifier: key }, title, surface })

/** `key` remounts the flow when the same task is sent again. */
export type SendTaskToBotRequest = SendTaskToBotTarget & { key: number }

let request: SendTaskToBotRequest | null = null
let opened = 0
const listeners = createListenerSet()

function publish(next: SendTaskToBotRequest | null): void {
  request = next
  listeners.notify()
}

export function openSendTaskToBot(target: SendTaskToBotTarget): void {
  opened += 1
  publish({ ...target, key: opened })
}

export function closeSendTaskToBot(): void {
  publish(null)
}

export function useSendTaskToBotRequest(): SendTaskToBotRequest | null {
  return useSyncExternalStore(listeners.subscribe, () => request)
}
