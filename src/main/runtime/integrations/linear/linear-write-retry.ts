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
    bodyEmpty?: boolean
    createFields?: LinearCreateFieldIntent
    templateId?: string
    useDefaultTemplate?: boolean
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
          // `--body=` replays an explicit empty body; blank stdin is refused by the CLI.
          ...(extra.bodyEmpty ? ['--body='] : extra.bodyRequired ? ['--body-file -'] : []),
          ...(extra.parent
            ? [`--parent=${commandToken(extra.parent.issue.identifier, 'PARENT_ISSUE')}`]
            : []),
          ...(extra.team ? [`--team=${commandToken(extra.team.key, 'TEAM_KEY')}`] : []),
          ...(extra.templateId !== undefined
            ? [`--template=${commandToken(extra.templateId, 'TEMPLATE_ID')}`]
            : extra.useDefaultTemplate === false
              ? ['--no-default-template']
              : []),
          ...linearCreateFieldRetryTokens(extra.createFields)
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
  const carriesBody = (extra.bodyRequired && !extra.bodyEmpty) || verb === 'comment'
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
      templateId: extra.templateId,
      useDefaultTemplate: extra.useDefaultTemplate,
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
    ...(fields.assigneeId === null
      ? ['--assignee=null']
      : fields.assigneeId
        ? [`--assignee=${commandToken(fields.assigneeId, 'ASSIGNEE_ID')}`]
        : []),
    ...(fields.priority !== undefined
      ? [`--priority=${linearPriorityRetryToken(fields.priority)}`]
      : []),
    ...(fields.estimate !== undefined ? [`--estimate=${fields.estimate ?? 'null'}`] : []),
    ...(fields.dueDate === null
      ? ['--due-date=null']
      : fields.dueDate
        ? [`--due-date=${fields.dueDate}`]
        : []),
    ...(fields.projectId === null
      ? ['--project=null']
      : fields.projectId
        ? [`--project=${commandToken(fields.projectId, 'PROJECT_ID')}`]
        : []),
    // `--no-labels` replays an explicitly empty set; with a template it would conflict, and omitted labels merge the same template labels.
    ...(fields.labelIds === undefined || (fields.labelIds.length === 0 && fields.templateApplied)
      ? []
      : fields.labelIds.length === 0
        ? ['--no-labels']
        : fields.labelIds.map((labelId) => `--label=${commandToken(labelId, 'LABEL_ID')}`))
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
