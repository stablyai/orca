import type {
  UnifiedTaskListResult,
  UnifiedTaskStateFilter
} from '#shared/work-items/unified-task-item'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalPositiveIntegerFlag, getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getCallerExecutionHostId } from '../workspace-selection/caller-host-worktree-selection'
import {
  formatUnifiedTaskList,
  formatUnifiedTaskSources,
  type UnifiedTaskSourcesResponse
} from './tasks-format'

function parseStateFilter(context: HandlerContext): UnifiedTaskStateFilter | undefined {
  const raw = getOptionalStringFlag(context.flags, 'state')?.trim().toLowerCase()
  if (raw === undefined) {
    return undefined
  }
  if (raw === 'open' || raw === 'closed' || raw === 'all') {
    return raw
  }
  throw new RuntimeClientError('invalid_argument', 'Invalid --state. Use open, closed, or all.')
}

export const TASKS_HANDLERS: Record<string, CommandHandler> = {
  'tasks sources': async (context) => {
    const repo = getOptionalStringFlag(context.flags, 'repo')
    const response = await context.client.call<UnifiedTaskSourcesResponse>('tasks.sources', {
      ...(repo ? { repo } : {}),
      cwd: context.cwd,
      hostId: getCallerExecutionHostId()
    })
    printResult(response, context.json, formatUnifiedTaskSources)
  },
  'tasks list': async (context) => {
    const source = getOptionalStringFlag(context.flags, 'source')
    const repo = getOptionalStringFlag(context.flags, 'repo')
    const query = getOptionalStringFlag(context.flags, 'query')
    const state = parseStateFilter(context)
    const limit = getOptionalPositiveIntegerFlag(context.flags, 'limit')
    const timeoutMs = getOptionalPositiveIntegerFlag(context.flags, 'timeout-ms')
    const allSources = context.flags.get('all-sources') === true

    const response = await context.client.call<UnifiedTaskListResult>('tasks.list', {
      ...(source ? { source } : {}),
      ...(repo ? { repo } : {}),
      cwd: context.cwd,
      hostId: getCallerExecutionHostId(),
      ...(query ? { query } : {}),
      ...(state ? { state } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(allSources ? { allSources: true } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {})
    })
    printResult(response, context.json, formatUnifiedTaskList)
  }
}
