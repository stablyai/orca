import type { LinearSaveIssueRequest } from '#shared/linear/agent-access'
import {
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getPresentStringFlag
} from '../arguments/flags'
import {
  buildLinearCurrentContext,
  getDueDateFlag,
  getOptionalWriteId,
  getPriorityFlag,
  getRequiredNonNegativeIntegerFlag,
  readLinearBody,
  getWriteWorkspaceId
} from './linear-request-builders'
import { RuntimeClientError } from '../runtime/connection/types'

export async function buildSaveIssueRequest(
  flags: Map<string, string | boolean>,
  cwd: string,
  remote: boolean
): Promise<LinearSaveIssueRequest> {
  const workspaceId = getWriteWorkspaceId(flags)
  // An empty --id must fail: save-issue reads a missing target as "create a new issue".
  const input = getPresentStringFlag(flags, 'id')
  const current = flags.get('current') === true
  if (input && current) {
    throw new RuntimeClientError('invalid_argument', 'Pass either <id> or --current, not both')
  }
  const body = await readLinearBody(flags, cwd, { required: false })
  const description = getOptionalStringFlagAllowingEmpty(flags, 'description')
  if (body !== undefined && description !== undefined) {
    throw new RuntimeClientError('invalid_argument', 'Use either --description or --body, not both')
  }
  const title = getPresentStringFlag(flags, 'title')
  if (title !== undefined && !title.trim()) {
    throw new RuntimeClientError('invalid_argument', 'Missing value for --title')
  }
  return {
    input,
    current,
    workspaceId,
    context: buildLinearCurrentContext(cwd, remote),
    team: getPresentNonBlankStringFlag(flags, 'team'),
    title,
    description: description ?? body,
    state: getPresentNonBlankStringFlag(flags, 'state'),
    assignee: getNullableStringFlag(flags, 'assignee'),
    priority: flags.has('priority') ? getPriorityFlag(flags, 'priority') : undefined,
    estimate: flags.has('estimate') ? getNullableEstimateFlag(flags, 'estimate') : undefined,
    dueDate: flags.has('due-date') ? getNullableDueDateFlag(flags, 'due-date') : undefined,
    labels: getSaveIssueLabels(flags),
    project: getNullableStringFlag(flags, 'project'),
    parentId: getNullableStringFlag(flags, 'parent-id'),
    writeId: getOptionalWriteId(flags)
  }
}

function getSaveIssueLabels(flags: Map<string, string | boolean>): string[] | undefined {
  if (!flags.has('label')) {
    return undefined
  }
  // A single empty value explicitly clears the whole label set.
  return flags.get('label') === '' ? [] : getPresentNonBlankRepeatedStringFlag(flags, 'label')
}

function getNullableStringFlag(
  flags: Map<string, string | boolean>,
  name: string
): string | null | undefined {
  const value = getPresentStringFlag(flags, name)
  return value === 'null' ? null : value
}

function getNullableEstimateFlag(
  flags: Map<string, string | boolean>,
  name: string
): number | null {
  return getOptionalStringFlag(flags, name) === 'null'
    ? null
    : getRequiredNonNegativeIntegerFlag(flags, name)
}

function getNullableDueDateFlag(flags: Map<string, string | boolean>, name: string): string | null {
  return getOptionalStringFlag(flags, name) === 'null' ? null : getDueDateFlag(flags, name)
}
