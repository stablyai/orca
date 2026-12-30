import type { AgentJournalToolCallItem } from './agent-session-journal-types'
import {
  normalizeNativeChatTaskList,
  type NativeChatTaskList
} from '../../native-chat/input/task-lists/native-chat-task-list'
import { asPlainRecord } from '../../validation/plain-record'

export const DSH_SNAPSHOT_LIMIT = 20

export function isDshTodoWriteName(name: string): boolean {
  return name.trim().toLowerCase() === 'todo_write'
}

function taskInput(input: unknown): Record<string, unknown> | null {
  if (typeof input !== 'string') {
    return asPlainRecord(input)
  }
  try {
    return asPlainRecord(JSON.parse(input))
  } catch {
    return null
  }
}

// DSH writes only {content, status}. Grok's same-named tool merges by id even without a merge flag.
export function dshTodoInput(input: unknown): Record<string, unknown> | null {
  const value = taskInput(input)
  if (!value || !Array.isArray(value.todos) || Object.keys(value).length !== 1) {
    return null
  }
  for (const entry of value.todos) {
    const task = asPlainRecord(entry)
    if (
      !task ||
      typeof task.content !== 'string' ||
      !task.content.trim() ||
      (task.status !== 'pending' && task.status !== 'in_progress' && task.status !== 'completed') ||
      Object.keys(task).length !== 2
    ) {
      return null
    }
  }
  return value
}

// ACP and imported DSH rows share this journal identity. Grok has a same-named merge tool.
export function isDshTaskItem(itemId: string, name: string): boolean {
  return itemId.startsWith('legacy:dsh:') && isDshTodoWriteName(name)
}

export function journalTaskCall(
  itemId: string,
  call: AgentJournalToolCallItem
): Pick<AgentJournalToolCallItem, 'name' | 'input'> {
  if (!isDshTaskItem(itemId, call.name)) {
    return call
  }
  const input = dshTodoInput(call.input)
  // An in-flight clear can still fail. Keep the prior plan until it settles.
  if (call.state === 'running' && Array.isArray(input?.todos) && !input.todos.length) {
    return call
  }
  return input || call.taskInputShortened ? { name: 'TodoWrite', input: input ?? call.input } : call
}

export function journalTaskList(
  itemId: string,
  body: AgentJournalToolCallItem
): NativeChatTaskList | null {
  const call = journalTaskCall(itemId, body)
  return (
    normalizeNativeChatTaskList(call.name, call.input) ??
    (body.taskInputShortened ? { tasks: [] } : null)
  )
}
