import type { LinearCreateRequest } from '../../shared/linear/agent-access'
import {
  getOptionalStringFlag,
  getPresentNonBlankRepeatedStringFlag,
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  buildLinearCurrentContext,
  getNullableDueDateFlag,
  getNullableNonNegativeIntegerFlag,
  getNullableSelectorFlag,
  getOptionalWriteId,
  getPriorityFlag,
  getWriteWorkspaceId,
  readLinearBody
} from './linear-request-builders'

export async function buildLinearCreateRequest(
  flags: Map<string, string | boolean>,
  cwd: string,
  remote: boolean
): Promise<LinearCreateRequest> {
  const workspaceId = getWriteWorkspaceId(flags)
  // An empty --parent must fail: create reads a missing parent as "top-level issue".
  const parentInput = getPresentStringFlag(flags, 'parent')
  const parentCurrent = flags.get('parent-current') === true
  if (parentInput && parentCurrent) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --parent or --parent-current, not both'
    )
  }
  const templateId = getPresentNonBlankStringFlag(flags, 'template')
  if (templateId !== undefined && flags.get('no-default-template') === true) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --template or --no-default-template, not both'
    )
  }
  // Linear merges template labels into supplied labels, so --no-labels skips the default template and cannot name one.
  if (templateId !== undefined && flags.get('no-labels') === true) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --template or --no-labels, not both'
    )
  }
  const body = await readLinearBody(flags, cwd, { required: false })
  return {
    title: getRequiredStringFlag(flags, 'title'),
    ...(body !== undefined ? { body } : {}),
    // An empty --team must fail: a missing team means the parent's.
    teamInput: getPresentStringFlag(flags, 'team'),
    projectInput: getNullableSelectorFlag(flags, 'project'),
    state: getOptionalStringFlag(flags, 'state'),
    assignee: getNullableSelectorFlag(flags, 'assignee'),
    priority: flags.has('priority') ? getPriorityFlag(flags, 'priority') : undefined,
    estimate: getNullableNonNegativeIntegerFlag(flags, 'estimate'),
    dueDate: getNullableDueDateFlag(flags, 'due-date'),
    labels: getLinearCreateLabels(flags),
    parentInput,
    parentCurrent,
    templateId,
    useDefaultTemplate:
      flags.get('no-default-template') === true || flags.get('no-labels') === true
        ? false
        : undefined,
    workspaceId,
    writeId: getOptionalWriteId(flags),
    context: buildLinearCurrentContext(cwd, remote)
  }
}

// `--no-labels` is the unambiguous empty set; a blank `--label` (e.g. from an unset shell variable) fails closed.
function getLinearCreateLabels(flags: Map<string, string | boolean>): string[] | undefined {
  const noLabels = flags.get('no-labels') === true
  if (noLabels && flags.has('label')) {
    throw new RuntimeClientError('invalid_argument', 'Use either --label or --no-labels, not both')
  }
  if (noLabels) {
    return []
  }
  if (!flags.has('label')) {
    return undefined
  }
  return getPresentNonBlankRepeatedStringFlag(flags, 'label')
}
