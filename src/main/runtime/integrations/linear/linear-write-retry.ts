import {
  linearError,
  type LinearAgentAccessError,
  sanitizeLinearErrorMessage
} from '../../../linear/issues/context/linear-access-errors'
import type { LinearCreateFieldIntent } from './linear-create-field-intent'
import type { LinearAgentWriteTarget } from './linear-agent-write-target'

export function linearCreateStyleUnconfirmed(
  verb: 'comment' | 'attach' | 'create',
  writeId: string,
  target: LinearAgentWriteTarget | null,
  extra: {
    parentId?: string | null
    team?: { id: string; key: string; name: string; workspaceId: string }
    parent?: LinearAgentWriteTarget | null
    title?: string
    url?: string
    bodyRequired?: boolean
    createFields?: LinearCreateFieldIntent
    cause?: string
  } = {}
): LinearAgentAccessError {
  const workspaceId = target?.workspaceId ?? extra.team?.workspaceId ?? ''
  // Preserve id/target for retry proof; mutable content cannot identify the original intent.
  const pinned =
    verb === 'create'
      ? [
          'orca linear create',
          `--workspace=${commandToken(workspaceId, 'WORKSPACE_ID')}`,
          `--write-id=${commandToken(writeId, 'WRITE_ID')}`,
          '--title TITLE_HERE',
          ...(extra.bodyRequired ? ['--body-file -'] : []),
          ...(extra.parent
            ? [`--parent=${commandToken(extra.parent.issue.identifier, 'PARENT_ISSUE')}`]
            : []),
          ...(extra.team ? [`--team=${commandToken(extra.team.key, 'TEAM_KEY')}`] : []).concat(
            linearCreateFieldRetryTokens(extra.createFields)
          )
        ].join(' ')
      : [
          `orca linear ${verb === 'attach' ? 'attach' : 'comment add'}`,
          commandToken(target?.issue.identifier ?? '', 'ISSUE_ID'),
          `--workspace=${commandToken(workspaceId, 'WORKSPACE_ID')}`,
          `--write-id=${commandToken(writeId, 'WRITE_ID')}`,
          ...(verb === 'comment' ? ['--body-file -'] : []),
          ...(verb === 'comment' && extra.parentId
            ? [`--reply-to=${commandToken(extra.parentId, 'COMMENT_ID')}`]
            : []),
          ...(verb === 'attach' ? ['--url URL_HERE', '--title TITLE_HERE'] : [])
        ].join(' ')
  const carriesBody = extra.bodyRequired || verb === 'comment'
  const retryPrefix = carriesBody ? 'Pipe the same body and r' : 'R'
  const bodyNote = carriesBody
    ? ' If the body is in a UTF-8 file, pass its path instead of `-`.'
    : ''
  const payloadNote =
    verb === 'attach'
      ? ' Replace TITLE_HERE/URL_HERE with the exact original payload values before running.'
      : verb === 'create'
        ? ' Replace TITLE_HERE with the exact original title before running.'
        : ''
  return linearError(
    'linear_write_unconfirmed',
    'Linear may have applied the write, but Orca could not confirm it.',
    {
      writeId,
      workspaceId,
      issueIdentifier: target?.issue.identifier,
      parentId: extra.parentId,
      team: extra.team ? { id: extra.team.id, key: extra.team.key } : undefined,
      parentIdentifier: extra.parent?.issue.identifier,
      createFields: extra.createFields,
      nextSteps: [
        `${retryPrefix}etry once with the pinned command: \`${pinned}\`.${payloadNote}${bodyNote}`
      ],
      ...(extra.cause ? { cause: sanitizeLinearErrorMessage(extra.cause) } : {})
    }
  )
}

function commandToken(value: string, placeholder: string): string {
  return /^[A-Za-z0-9._:@%+=,/-]+$/.test(value) ? value : placeholder
}

function linearCreateFieldRetryTokens(fields: LinearCreateFieldIntent | undefined): string[] {
  if (!fields) {
    return []
  }
  return [
    ...(fields.stateId ? [`--state=${commandToken(fields.stateId, 'STATE_ID')}`] : []),
    ...(fields.assigneeId ? [`--assignee=${commandToken(fields.assigneeId, 'ASSIGNEE_ID')}`] : []),
    ...(fields.priority !== undefined
      ? [`--priority=${linearPriorityRetryToken(fields.priority)}`]
      : []),
    ...(fields.estimate !== undefined && fields.estimate !== null
      ? [`--estimate=${fields.estimate}`]
      : []),
    ...(fields.dueDate ? [`--due-date=${fields.dueDate}`] : []),
    ...(fields.projectId ? [`--project=${commandToken(fields.projectId, 'PROJECT_ID')}`] : []),
    ...(fields.labelIds ?? []).map((labelId) => `--label=${commandToken(labelId, 'LABEL_ID')}`)
  ]
}

function linearPriorityRetryToken(priority: number): string {
  if (priority === 1) {
    return 'urgent'
  }
  if (priority === 2) {
    return 'high'
  }
  if (priority === 3) {
    return 'medium'
  }
  if (priority === 4) {
    return 'low'
  }
  return 'none'
}
