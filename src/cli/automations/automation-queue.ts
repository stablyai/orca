import type {
  AutomationQueueItem,
  AutomationQueueItemSource
} from '../../shared/automations/queue/automation-queue-types'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

function formatItem(item: AutomationQueueItem, position?: number): string {
  const lead = position === undefined ? item.label : `${position}. ${item.label}`
  const detail = [item.title, item.repo, item.source, item.worktreeId].filter(Boolean).join(' · ')
  return [
    detail ? `${lead}  ${detail}` : lead,
    item.note ? `   ${item.note}` : null,
    `   id: ${item.id}`
  ]
    .filter((line): line is string => line !== null)
    .join('\n')
}

export function formatAutomationQueueItems({ items }: { items: AutomationQueueItem[] }): string {
  return items.length === 0
    ? 'The queue is empty.'
    : items.map((item, index) => formatItem(item, index + 1)).join('\n')
}

export function formatAutomationQueueNext({ item }: { item: AutomationQueueItem | null }): string {
  return item ? formatItem(item) : 'The queue is empty.'
}

function getSourceFlag(
  flags: Map<string, string | boolean>
): AutomationQueueItemSource | undefined {
  const source = getOptionalStringFlag(flags, 'source')
  if (source === undefined || source === 'resume' || source === 'todo') {
    return source
  }
  throw new RuntimeClientError('invalid_argument', '--source must be resume or todo.')
}

export const AUTOMATION_QUEUE_HANDLERS: Record<string, CommandHandler> = {
  'automations queue list': async ({ flags, client, json }) => {
    const result = await client.call<{ items: AutomationQueueItem[] }>('automation.queue.list', {
      id: getRequiredStringFlag(flags, 'id')
    })
    printResult(result, json, formatAutomationQueueItems)
  },
  'automations queue add': async ({ flags, client, json }) => {
    const source = getSourceFlag(flags)
    const index = getOptionalPositiveIntegerFlag(flags, 'index')
    const result = await client.call<{ item: AutomationQueueItem }>('automation.queue.add', {
      id: getRequiredStringFlag(flags, 'id'),
      label: getRequiredStringFlag(flags, 'label'),
      title: getOptionalStringFlag(flags, 'title'),
      note: getOptionalStringFlag(flags, 'note'),
      repo: getOptionalStringFlag(flags, 'repo'),
      worktreeId: getOptionalStringFlag(flags, 'worktree'),
      ...(source ? { source } : {}),
      ...(index !== undefined ? { index: index - 1 } : {})
    })
    printResult(result, json, ({ item }) => `Queued ${formatItem(item)}`)
  },
  'automations queue remove': async ({ flags, client, json }) => {
    const result = await client.call<{ removed: boolean; itemId: string }>(
      'automation.queue.remove',
      { id: getRequiredStringFlag(flags, 'id'), itemId: getRequiredStringFlag(flags, 'item') }
    )
    printResult(result, json, ({ removed, itemId }) =>
      removed ? `Removed ${itemId} from the queue.` : `${itemId} was not in the queue.`
    )
  },
  'automations queue move': async ({ flags, client, json }) => {
    const position = getOptionalPositiveIntegerFlag(flags, 'index')
    if (position === undefined) {
      throw new RuntimeClientError('invalid_argument', 'Missing required --index (1 is the front).')
    }
    const result = await client.call<{ items: AutomationQueueItem[] }>('automation.queue.move', {
      id: getRequiredStringFlag(flags, 'id'),
      itemId: getRequiredStringFlag(flags, 'item'),
      index: position - 1
    })
    printResult(result, json, formatAutomationQueueItems)
  },
  'automations queue next': async ({ flags, client, json }) => {
    const result = await client.call<{ item: AutomationQueueItem | null }>(
      'automation.queue.next',
      {
        id: getRequiredStringFlag(flags, 'id')
      }
    )
    printResult(result, json, formatAutomationQueueNext)
  }
}
