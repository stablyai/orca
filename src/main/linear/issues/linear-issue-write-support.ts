import { createLinearClient, type LinearClient } from '../requests/linear-sdk'
import {
  RateLimitedLinearError,
  ResponseUnreadableLinearError
} from '../requests/linear-graphql-errors'
import { acquire, release } from '../requests/linear-request-concurrency'
import { clearToken } from '../accounts/linear-token-store'
import { isAuthError, type LinearClientForWorkspace } from '../accounts/linear-account-client'
import { chromiumNetError } from '../../network/chromium-net-error'
import type {
  LinearAttachmentByUuidResponse,
  LinearCommentByUuidResponse,
  LinearIssueByUuidResponse
} from './linear-issue-query-documents'

export type LinearWriteFailureKind =
  | 'duplicate_id'
  | 'failed'
  | 'network'
  | 'rate_limited'
  | 'unconfirmed'

export class LinearWriteFailure extends Error {
  readonly kind: LinearWriteFailureKind
  readonly cause: unknown

  constructor(kind: LinearWriteFailureKind, message: string, cause?: unknown) {
    super(message)
    this.name = 'LinearWriteFailure'
    this.kind = kind
    this.cause = cause
  }
}

export type LinearIssueWriteRecord = {
  id: string
  identifier: string
  title: string
  description?: string | null
  url: string
  team: { id: string; key: string; name: string }
  state: { id: string; name: string } | null
  parent: { id: string; identifier: string } | null
  project?: { id: string; name: string } | null
  assignee?: { id: string; displayName: string } | null
  priority?: number | null
  estimate?: number | null
  dueDate?: string | null
  labelIds?: string[] | null
  labels?: { id: string; name: string }[]
}

export type LinearCommentWriteRecord = {
  id: string
  url: string | null
  body: string
  issue: { id: string; identifier: string; url: string }
  parentId: string | null
  threadRootId: string | null
}

export type LinearAttachmentWriteRecord = {
  id: string
  title: string
  url: string
  issue: { id: string; identifier: string; url: string }
}
export function linearWriteMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isDuplicateIdError(error: unknown): boolean {
  const message = linearWriteMessage(error).toLowerCase()
  return (
    message.includes('duplicate') ||
    message.includes('already exists') ||
    message.includes('already in use') ||
    message.includes('id has already')
  )
}

function errorCauseCode(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return ''
  }
  const cause = (error as { cause?: unknown }).cause
  if (!cause || typeof cause !== 'object') {
    return ''
  }
  const code = (cause as { code?: unknown }).code
  return typeof code === 'string' ? code.toLowerCase() : ''
}

export function classifyLinearWriteFailure(error: unknown): LinearWriteFailure {
  if (error instanceof LinearWriteFailure) {
    return error
  }
  if (error instanceof ResponseUnreadableLinearError) {
    return new LinearWriteFailure('unconfirmed', linearWriteMessage(error), error)
  }
  if (error instanceof RateLimitedLinearError) {
    // A partial GraphQL response can include a successful mutation.
    return new LinearWriteFailure(
      error.data != null ? 'unconfirmed' : 'rate_limited',
      error.message,
      error
    )
  }
  if (isDuplicateIdError(error)) {
    return new LinearWriteFailure('duplicate_id', linearWriteMessage(error), error)
  }
  const message = linearWriteMessage(error)
  const lower = message.toLowerCase()
  const code = errorCauseCode(error)
  const netError = chromiumNetError(error)
  if (
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    code === 'enotfound' ||
    code === 'econnrefused' ||
    netError === 'net::ERR_NAME_NOT_RESOLVED' ||
    netError === 'net::ERR_CONNECTION_REFUSED'
  ) {
    return new LinearWriteFailure('network', message, error)
  }
  if (
    netError !== null ||
    lower.includes('abort') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('network') ||
    lower.includes('econnreset') ||
    lower.includes('fetch failed') ||
    lower.includes('socket')
  ) {
    return new LinearWriteFailure('unconfirmed', message, error)
  }
  return new LinearWriteFailure('failed', message, error)
}

export async function runLinearWrite<T>(
  entry: LinearClientForWorkspace,
  signal: AbortSignal | undefined,
  write: (client: LinearClient) => Promise<T>,
  beforeInvoke?: () => void
): Promise<T> {
  await acquire(signal)
  try {
    signal?.throwIfAborted()
    const client = signal ? createLinearClient({ ...entry.credential, signal }) : entry.client
    beforeInvoke?.()
    return await write(client)
  } catch (error) {
    if (error instanceof LinearWriteFailure) {
      throw error
    }
    if (isAuthError(error)) {
      await clearToken(entry.workspace.id)
      throw error
    }
    throw classifyLinearWriteFailure(error)
  } finally {
    release()
  }
}

export async function runLinearLookup<T>(
  entry: LinearClientForWorkspace,
  lookup: () => Promise<T>,
  signal?: AbortSignal
): Promise<T | null> {
  await acquire(signal)
  try {
    signal?.throwIfAborted()
    return await lookup()
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry.workspace.id)
      throw error
    }
    if (isLinearLookupMiss(error)) {
      return null
    }
    throw error
  } finally {
    release()
  }
}

export function isLinearLookupMiss(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  // Normalize SDK missing-entity throws to nullable lookup results, avoiding false write failures.
  return message.includes('Entity not found:') && message.includes('Could not find referenced')
}

export async function confirmLinearWrite<T>(
  message: string,
  readback: () => Promise<T>
): Promise<T> {
  try {
    return await readback()
  } catch (error) {
    throw new LinearWriteFailure('unconfirmed', message, error)
  }
}

export function mapRawCommentWriteRecord(
  comment: NonNullable<LinearCommentByUuidResponse['comment']>
): LinearCommentWriteRecord | null {
  const issue = comment.issue
  if (!issue?.id || !issue.identifier || !issue.url) {
    return null
  }
  const parentId = comment.parent?.id ?? null
  return {
    id: comment.id,
    url: comment.url ?? null,
    body: comment.body ?? '',
    issue: {
      id: issue.id,
      identifier: issue.identifier,
      url: issue.url
    },
    parentId,
    threadRootId: parentId ?? comment.id
  }
}

export function mapRawAttachmentWriteRecord(
  attachment: NonNullable<LinearAttachmentByUuidResponse['attachment']>
): LinearAttachmentWriteRecord | null {
  const issue = attachment.issue
  if (!issue?.id || !issue.identifier || !issue.url || !attachment.url) {
    return null
  }
  return {
    id: attachment.id,
    title: attachment.title ?? attachment.url,
    url: attachment.url,
    issue: {
      id: issue.id,
      identifier: issue.identifier,
      url: issue.url
    }
  }
}

export function mapRawIssueWriteRecord(
  issue: NonNullable<LinearIssueByUuidResponse['issue']>
): LinearIssueWriteRecord {
  return {
    ...issue,
    labels: issue.labels?.nodes ?? []
  }
}
