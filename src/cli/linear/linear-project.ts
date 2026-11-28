import type {
  LinearProjectCreateRequest,
  LinearProjectListRequest
} from '../../shared/linear/agent-access'
import type {
  LinearProjectCreateResult,
  LinearProjectListResult
} from '../../shared/linear/agent-result-types'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import {
  getDueDateFlag,
  getPriorityFlag,
  getRequiredRepeatedStringFlag,
  readLinearBody,
  rejectAllWorkspaceForWrite
} from './linear-request-builders'
import {
  formatLinearProjectCreate,
  formatLinearProjectList,
  printLinearProjectListWarnings
} from './linear-format'

const LINEAR_WRITE_TIMEOUT_MS = 75_000

export const LINEAR_PROJECT_HANDLERS: Record<string, CommandHandler> = {
  'linear project list': async ({ flags, client, json }) => {
    const request: LinearProjectListRequest = {
      query: getOptionalStringFlag(flags, 'query'),
      limit: getOptionalPositiveIntegerFlag(flags, 'limit'),
      workspaceId: getOptionalStringFlag(flags, 'workspace')
    }
    const response = await client.call<LinearProjectListResult>('linear.agentProjectList', request)
    if (!json) {
      printLinearProjectListWarnings(response.result)
    }
    printResult(response, json, formatLinearProjectList)
  },
  'linear project create': async ({ flags, client, cwd, json }) => {
    rejectAllWorkspaceForWrite(flags)
    const content = await readLinearBody(flags, cwd, { required: false })
    const request: LinearProjectCreateRequest = {
      name: getRequiredStringFlag(flags, 'name'),
      teamInputs: getRequiredRepeatedStringFlag(flags, 'team'),
      description: getOptionalStringFlag(flags, 'description'),
      ...(content !== undefined ? { content } : {}),
      priority: flags.has('priority') ? getPriorityFlag(flags, 'priority') : undefined,
      startDate: flags.has('start-date') ? getDueDateFlag(flags, 'start-date') : undefined,
      targetDate: flags.has('target-date') ? getDueDateFlag(flags, 'target-date') : undefined,
      workspaceId: getOptionalStringFlag(flags, 'workspace')
    }
    const response = await client.call<LinearProjectCreateResult>(
      'linear.agentProjectCreate',
      request,
      { timeoutMs: LINEAR_WRITE_TIMEOUT_MS }
    )
    printResult(response, json, formatLinearProjectCreate)
  }
}
