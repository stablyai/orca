// What `orca linear` changes for a bot that works under its own name, in the shape of the signed-in writes.
import { randomUUID } from 'node:crypto'
import {
  LINEAR_WRITE_BODY_CAP,
  type LinearCommentAddRequest,
  type LinearCreateRequest,
  type LinearIssueTaskUpdateRequest,
  type LinearStatusSetRequest
} from '#shared/linear/agent-access'
import type {
  LinearCommentAddResult,
  LinearCreateResult,
  LinearIssueTaskUpdateResult,
  LinearStatusSetResult
} from '#shared/linear/agent-result-types'
import { isLinearUuid } from '#shared/linear/uuid'
import {
  LinearOwnNameChange,
  LinearOwnNameComment,
  LinearOwnNameIssue,
  LinearOwnNameSubIssue,
  type LinearOwnNameWork
} from '#shared/connectors/linear-own-name'
import {
  isSameLinearIssue,
  WAKING_PLACE_REFUSAL,
  wakingLinearIssue,
  withAskedBy,
  type BotWriteTurn
} from '../../../../../bots/access/bot-owner-writes'
import {
  notUnderOwnName,
  type LinearOwnName
} from '../../../../../bots/connectors/bot-linear-own-name'
import { linearError } from '../../../../../linear/issues/context/linear-access-errors'
import { linearWriteIssueRef } from '../../../../integrations/linear/linear-write-results'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { issueNamed } from './linear-own-name-reads'

const checkedBody = (body: string): string => {
  if (body.length > LINEAR_WRITE_BODY_CAP) {
    throw linearError('linear_body_too_large', 'That text is too large for Linear.')
  }
  return body
}

export async function commentUnderOwnName(
  own: LinearOwnName,
  request: LinearCommentAddRequest,
  write: BotWriteTurn | null,
  runtime: OrcaRuntimeService
): Promise<LinearCommentAddResult> {
  const { identifier } = await issueNamed(own, request, runtime)
  const waking = wakingLinearIssue(write)
  if (waking) {
    const { issue } = await own.ask({ op: 'issue', issue: identifier }, LinearOwnNameIssue)
    if (isSameLinearIssue(waking, issue.identifier)) {
      throw linearError('linear_waking_issue', WAKING_PLACE_REFUSAL)
    }
  }
  const { replyTo, writeId = randomUUID() } = request
  if (replyTo && !isLinearUuid(replyTo)) {
    throw linearError('linear_comment_not_found', '--reply-to must be the id of a comment.')
  }
  const { bot, askers } = own
  const body = checkedBody(
    withAskedBy(request.body, write ?? (askers ? { bot, turn: { askers: [...askers] } } : null))
  )
  const { issue, comment } = await own.ask(
    { op: 'comment', issue: identifier, body, writeId, ...(replyTo ? { replyTo } : {}) },
    LinearOwnNameComment
  )
  return {
    comment: { ...comment, parentId: replyTo ?? null },
    issue: linearWriteIssueRef(issue),
    meta: {
      workspaceId: own.workspace.id,
      bodyChars: body.length,
      writeId,
      deduplicated: false
    }
  }
}

export async function createUnderOwnName(
  own: LinearOwnName,
  request: LinearCreateRequest,
  runtime: OrcaRuntimeService
): Promise<LinearCreateResult> {
  const { title, body, state, assignee, labels, priority, writeId = randomUUID() } = request
  const { parentInput, parentCurrent, projectInput, estimate, dueDate } = request
  const isMe = assignee?.trim().toLowerCase() === 'me'
  if (projectInput || estimate !== undefined || dueDate || isMe) {
    throw notUnderOwnName(own)
  }
  const team = request.teamInput ?? request.teamKey
  const fields = {
    title,
    writeId,
    ...(body ? { body: checkedBody(body) } : {}),
    ...(state ? { state } : {}),
    ...(assignee ? { assignee } : {}),
    ...(labels?.length ? { labels } : {}),
    ...(priority === undefined ? {} : { priority })
  }
  const meta = { workspaceId: own.workspace.id, writeId, deduplicated: false }
  if (parentInput || parentCurrent) {
    const named = { input: parentInput, current: parentCurrent, context: request.context }
    const { identifier } = await issueNamed(own, named, runtime)
    const { issue, parent } = await own.ask(
      { op: 'create_sub_issue', parent: identifier, ...(team ? { team } : {}), ...fields },
      LinearOwnNameSubIssue
    )
    return { issue: { ...issue, parent }, meta }
  }
  if (!team) {
    throw linearError('linear_team_required', 'Pass --team.')
  }
  const { issue } = await own.ask({ op: 'create', team, ...fields }, LinearOwnNameIssue)
  return { issue: { ...issue, parent: null }, meta }
}

type Fields = Omit<Extract<LinearOwnNameWork, { op: 'set' }>, 'op' | 'issue'>

async function changed(
  own: LinearOwnName,
  request: LinearStatusSetRequest | LinearIssueTaskUpdateRequest,
  fields: Fields,
  runtime: OrcaRuntimeService
) {
  const { identifier } = await issueNamed(own, request, runtime)
  return await own.ask({ op: 'set', issue: identifier, ...fields }, LinearOwnNameChange)
}

export async function statusUnderOwnName(
  own: LinearOwnName,
  request: LinearStatusSetRequest,
  runtime: OrcaRuntimeService
): Promise<LinearStatusSetResult> {
  const { before, issue } = await changed(own, request, { state: request.to }, runtime)
  return {
    issue: linearWriteIssueRef(issue),
    state: issue.state,
    previousState: { id: before.state.id, name: before.state.name },
    meta: { workspaceId: own.workspace.id, alreadyInState: before.state.id === issue.state.id }
  }
}

function fieldsOf({
  operation,
  assigneeMe,
  assigneeId,
  labelMode,
  labels
}: LinearIssueTaskUpdateRequest): Fields | null {
  if (operation === 'assignee' && !assigneeMe && assigneeId !== undefined) {
    return { assignee: assigneeId }
  }
  if (operation !== 'labels' || !labels?.length) {
    return null
  }
  return labelMode === 'add'
    ? { addLabels: labels }
    : labelMode === 'remove'
      ? { removeLabels: labels }
      : null
}

export async function taskUnderOwnName(
  own: LinearOwnName,
  request: LinearIssueTaskUpdateRequest,
  runtime: OrcaRuntimeService
): Promise<LinearIssueTaskUpdateResult> {
  const fields = fieldsOf(request)
  if (!fields) {
    throw notUnderOwnName(own)
  }
  const { before, issue } = await changed(own, request, fields, runtime)
  const isAssignee = request.operation === 'assignee'
  const shown = ({ assignee, labels }: typeof issue) =>
    isAssignee ? { assignee: assignee ?? null } : { labels }
  const ids = ({ labels }: typeof issue) =>
    labels
      .map(({ id }) => id)
      .toSorted()
      .join()
  return {
    issue: linearWriteIssueRef(issue),
    operation: request.operation,
    previous: shown(before),
    current: shown(issue),
    meta: {
      workspaceId: own.workspace.id,
      alreadySet: isAssignee
        ? before.assignee?.id === issue.assignee?.id
        : ids(before) === ids(issue)
    }
  }
}
