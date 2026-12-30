import {
  LINEAR_AUTHENTICATION_ERROR,
  isIntegrationCredentialDecryptionError
} from '../../../shared/secure-storage/integration-credential-errors'
import type { LinearIssue } from '../../../shared/linear/issue-types'
import type { LinearWorkspaceSelection } from '../../../shared/linear/workspace-types'
import {
  isSmartWorkspaceLinearIssueIntentMatch,
  parseBoundedSmartWorkspaceLinearIssueUrlIntent
} from '#shared/new-workspace/smart-workspace-linear-intent'
import { acquire, release } from '../requests/linear-request-concurrency'
import { clearToken } from '../accounts/linear-token-store'
import { getClients, isAuthError } from '../accounts/linear-account-client'
import { getRequiredEntry } from './context/issue-context-resolution'
import { readLinearIssueDetail } from './linear-issue-detail'
import { getDescriptionImageUrls } from './linear-description-images'
import { buildLinearListIssueFilter } from './issue-list-filter'
import {
  ATTACHMENT_BY_UUID_QUERY,
  COMMENT_BY_UUID_QUERY,
  ISSUE_BY_UUID_QUERY,
  SEARCH_ISSUES_QUERY,
  type LinearAttachmentByUuidResponse,
  type LinearCommentByUuidResponse,
  type LinearIssueByUuidResponse,
  type LinearIssueConnectionResponse,
  type LinearRawVariables
} from './linear-issue-query-documents'
import {
  mapRawIssueForWorkspace,
  shouldThrowAuthError,
  sortAndLimitIssues
} from './linear-issue-query-support'
import {
  isLinearLookupMiss,
  mapRawAttachmentWriteRecord,
  mapRawCommentWriteRecord,
  mapRawIssueWriteRecord,
  runLinearLookup,
  type LinearAttachmentWriteRecord,
  type LinearCommentWriteRecord,
  type LinearIssueWriteRecord
} from './linear-issue-write-support'

const ISSUE_DETAIL_TIMEOUT_MS = 30_000

export async function getIssue(
  id: string,
  workspaceId?: LinearWorkspaceSelection | null
): Promise<LinearIssue | null> {
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(new Error('Linear issue detail lookup timed out')),
    ISSUE_DETAIL_TIMEOUT_MS
  )
  try {
    return await readIssueWithSignal(id, workspaceId, controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

async function readIssueWithSignal(
  id: string,
  workspaceId: LinearWorkspaceSelection | null | undefined,
  signal: AbortSignal
): Promise<LinearIssue | null> {
  const entries = await getClients(workspaceId, signal)
  if (entries.length === 0) {
    return null
  }

  let failure: unknown
  for (const entry of entries) {
    await acquire(signal)
    try {
      const mapped = await readLinearIssueDetail(entry, id)
      if (!mapped) {
        continue
      }
      const descriptionImageUrls = await getDescriptionImageUrls(
        entry,
        mapped.id,
        mapped.description,
        signal
      )
      signal.throwIfAborted()
      return { ...mapped, ...(descriptionImageUrls ? { descriptionImageUrls } : {}) }
    } catch (error) {
      signal.throwIfAborted()
      if (isAuthError(error)) {
        await clearToken(entry.workspace.id)
        const authFailure = new Error(LINEAR_AUTHENTICATION_ERROR)
        if (shouldThrowAuthError(workspaceId)) {
          throw authFailure
        }
        failure ??= authFailure
      } else if (!isLinearLookupMiss(error)) {
        console.warn('[linear] getIssue failed:', error)
        failure ??= error
      }
    } finally {
      release()
    }
  }
  // Null means Linear has no such issue, so a failed read must not end that way.
  if (failure) {
    throw failure
  }
  return null
}

export async function getIssueByUuidForAgent(
  id: string,
  workspaceId?: string | null,
  signal?: AbortSignal
): Promise<LinearIssueWriteRecord | null> {
  const entry = (await getClients(workspaceId, signal))[0]
  if (!entry) {
    return null
  }

  return runLinearLookup(
    entry,
    async () => {
      const result = await entry.client.client.rawRequest<
        LinearIssueByUuidResponse,
        LinearRawVariables
      >(ISSUE_BY_UUID_QUERY, { id })
      const issue = result.data?.issue ?? null
      return issue ? mapRawIssueWriteRecord(issue) : null
    },
    signal
  )
}

export async function getCommentByUuidForAgent(
  id: string,
  workspaceId?: string | null,
  signal?: AbortSignal
): Promise<LinearCommentWriteRecord | null> {
  const entry =
    signal && workspaceId
      ? await getRequiredEntry(workspaceId, signal)
      : (await getClients(workspaceId))[0]
  if (!entry) {
    return null
  }

  return runLinearLookup(
    entry,
    async () => {
      const result = await entry.client.client.rawRequest<
        LinearCommentByUuidResponse,
        LinearRawVariables
      >(COMMENT_BY_UUID_QUERY, { id })
      const comment = result.data?.comment
      return comment ? mapRawCommentWriteRecord(comment) : null
    },
    signal
  )
}

export async function getAttachmentByUuidForAgent(
  id: string,
  workspaceId?: string | null,
  signal?: AbortSignal
): Promise<LinearAttachmentWriteRecord | null> {
  const entry = (await getClients(workspaceId, signal))[0]
  if (!entry) {
    return null
  }

  return runLinearLookup(
    entry,
    async () => {
      const result = await entry.client.client.rawRequest<
        LinearAttachmentByUuidResponse,
        LinearRawVariables
      >(ATTACHMENT_BY_UUID_QUERY, { id })
      const attachment = result.data?.attachment
      return attachment ? mapRawAttachmentWriteRecord(attachment) : null
    },
    signal
  )
}

export async function getIssueCommentThreadRoot(
  issueId: string,
  commentId: string,
  workspaceId?: string | null,
  signal?: AbortSignal
): Promise<{ id: string; parentId: string | null } | null> {
  const comment = await getCommentByUuidForAgent(commentId, workspaceId, signal)
  if (!comment || comment.issue.id !== issueId) {
    return null
  }
  return { id: comment.threadRootId ?? comment.id, parentId: comment.parentId }
}

export async function searchIssues(
  query: string,
  limit = 20,
  workspaceId?: LinearWorkspaceSelection | null,
  scope?: { filter?: 'open' | 'completed'; teamIds?: string[] }
): Promise<LinearIssue[]> {
  const filter = buildLinearListIssueFilter({
    filter: scope?.filter ?? 'all',
    teamIds: scope?.teamIds
  })
  const entries = await getClients(workspaceId)
  if (entries.length === 0) {
    return []
  }

  const link = parseBoundedSmartWorkspaceLinearIssueUrlIntent(query)
  const results = await Promise.allSettled(
    entries.map(async (entry) => {
      await acquire()
      try {
        const result = await entry.client.client.rawRequest<
          LinearIssueConnectionResponse,
          LinearRawVariables
        >(SEARCH_ISSUES_QUERY, {
          term: link?.identifier ?? query,
          first: limit,
          ...(filter ? { filter } : {})
        })
        const nodes = result.data?.searchIssues?.nodes ?? []
        const issues = nodes.map((issue) => mapRawIssueForWorkspace(entry, issue))
        // Another workspace can have the same identifier.
        return link
          ? issues.filter((issue) => isSmartWorkspaceLinearIssueIntentMatch(link, issue))
          : issues
      } catch (error) {
        if (isAuthError(error)) {
          await clearToken(entry.workspace.id)
        } else {
          console.warn('[linear] searchIssues failed:', error)
        }
        throw error
      } finally {
        release()
      }
    })
  )
  const successful = results.flatMap((result) =>
    result.status === 'fulfilled' ? result.value : []
  )
  const failure = results.find((result) => result.status === 'rejected')
  if (failure?.status === 'rejected' && results.every((result) => result.status === 'rejected')) {
    if (isIntegrationCredentialDecryptionError(failure.reason)) {
      throw failure.reason
    }
    if (results.some((result) => result.status === 'rejected' && isAuthError(result.reason))) {
      throw new Error(LINEAR_AUTHENTICATION_ERROR)
    }
    throw new Error('Unable to load Linear issues. Try again.')
  }
  // Single-workspace results must retain Linear relevance ranking instead of updatedAt order.
  if (entries.length === 1) {
    return successful.slice(0, limit)
  }
  return sortAndLimitIssues(successful, limit)
}
