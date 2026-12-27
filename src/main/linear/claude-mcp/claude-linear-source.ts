import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { LINEAR_ISSUE_LIST_MAX } from '#shared/linear/issue-read-limits'
import {
  LINEAR_CLOSED_STATE_TYPES,
  type LinearComment,
  type LinearIssue
} from '#shared/linear/issue-types'
import { CLAUDE_LINEAR_ERRORS, claudeLinearError } from '#shared/linear/claude-linear-errors'
import type { LinearCollectionResult, LinearWorkspace } from '#shared/linear/workspace-types'
import { taskProviderFailure } from '#shared/work-items/task-provider-failure'
import { replaceCredentialMetadataFile } from '../../credentials/credential-file-io'
import { ensureOrcaUserDir, orcaUserDir } from '../../credentials/orca-user-directory'
import { normalizeWorkspace } from '../accounts/linear-workspace-record'
import { getStatus } from '../accounts/linear-account-client'
import { isLinearAgentCall, linearConnectionChoice } from '../accounts/linear-connection-choice'
import type { LinearListFilter } from '../issues/linear-issue-listing'
import {
  claudeLinearIssueFilter,
  type ClaudeLinearIssueAttributes,
  type ClaudeLinearIssueFilter
} from './claude-linear-issue-filter'
import {
  parseClaudeLinearComments,
  parseClaudeLinearIssue,
  parseClaudeLinearPage
} from './claude-linear-output'
import { readClaudeLinearPages } from './claude-linear-pages'
import type { ClaudeLinearCall } from './claude-linear-session'

const ISSUE_FIELDS = {
  identifier: true,
  title: true,
  url: true,
  status: true,
  statusType: true,
  priority: true,
  team: true,
  project: true,
  assignee: { select: { id: true, name: true, displayName: true } },
  labels: { select: { id: true, name: true } },
  estimate: true,
  dueDate: true,
  createdAt: true,
  updatedAt: true,
  gitBranchName: true
}

/** Which workspace the user chose to read through Claude. It holds no credential: Claude keeps those. */
const choicePath = (): string => join(orcaUserDir(), 'linear-claude-mcp.json')

export async function saveClaudeLinearChoice(workspace: LinearWorkspace): Promise<void> {
  await ensureOrcaUserDir()
  await replaceCredentialMetadataFile(choicePath(), JSON.stringify(workspace))
}

export async function clearClaudeLinearChoice(): Promise<void> {
  await rm(choicePath(), { force: true })
}

/** The workspace read through Claude, or null for an agent, before the user opts in, or when a key or login is used. */
export async function claudeLinearWorkspace(): Promise<LinearWorkspace | null> {
  if (isLinearAgentCall()) {
    return null
  }
  const choice = await linearConnectionChoice()
  if (choice === 'apiKey' || (choice === null && (await getStatus()).connected)) {
    return null
  }
  try {
    const workspace = normalizeWorkspace(JSON.parse(await readFile(choicePath(), 'utf-8')))
    return workspace && { ...workspace, viaClaude: true }
  } catch {
    return null
  }
}

/** `unused` when Claude is not the source, so callers keep their not-connected answer. */
export async function readThroughClaude<T>(
  unused: T,
  read: (call: ClaudeLinearCall, workspace: LinearWorkspace, userId: string) => Promise<T>
): Promise<T> {
  const workspace = await claudeLinearWorkspace()
  if (!workspace) {
    return unused
  }
  const { withClaudeLinear } = await import('./claude-linear-session')
  return withClaudeLinear((call, viewer) => {
    if (viewer.workspace.id !== workspace.id) {
      throw claudeLinearError('linear.claudeOtherWorkspace')
    }
    return read(call, workspace, viewer.id)
  })
}

/** Why a change was refused when no key or login may send it. */
export async function linearWriteUnavailable(): Promise<{ ok: false; error: string }> {
  return (await linearConnectionChoice()) === 'claude' || (await claudeLinearWorkspace())
    ? taskProviderFailure('linear.claudeReadOnly', CLAUDE_LINEAR_ERRORS['linear.claudeReadOnly'])
    : taskProviderFailure('linear.notConnected', 'Not connected to Linear')
}

export function listClaudeLinearIssues(
  filter: LinearListFilter,
  limit: number,
  attributes?: ClaudeLinearIssueAttributes
): Promise<LinearCollectionResult<LinearIssue>> {
  return readThroughClaude<LinearCollectionResult<LinearIssue>>(
    { items: [] },
    async (call, workspace, userId) => {
      const view =
        filter === 'all' || filter === 'open'
          ? { type: 'All' }
          : { type: 'User', userId, facet: filter === 'created' ? 'created' : 'assigned' }
      const statusType =
        filter === 'completed'
          ? { $is: LINEAR_CLOSED_STATE_TYPES }
          : { $not: LINEAR_CLOSED_STATE_TYPES }
      const matching = await claudeLinearIssueFilter(call, attributes)
      return matching
        ? readClaudeLinearIssuePages(call, workspace, view, limit, {
            filter: { ...(filter === 'all' ? {} : { statusType }), ...matching.filter },
            keep: matching.keep
          })
        : { items: [] }
    }
  )
}

export function readClaudeLinearIssuePages(
  call: ClaudeLinearCall,
  workspace: LinearWorkspace,
  view: Record<string, unknown>,
  limit: number,
  matching?: ClaudeLinearIssueFilter
): Promise<LinearCollectionResult<LinearIssue>> {
  const filter = matching?.filter ?? {}
  return readClaudeLinearPages(
    call,
    'ListIssues',
    {
      view,
      orderBy: 'updatedAt',
      select: ISSUE_FIELDS,
      ...(Object.keys(filter).length > 0 ? { filter } : {})
    },
    'issues',
    (row) => parseClaudeLinearIssue(row, workspace),
    Math.min(limit, LINEAR_ISSUE_LIST_MAX),
    matching?.keep
  )
}

export function getClaudeLinearIssue(
  id: string,
  workspaceId?: string | null
): Promise<LinearIssue | null> {
  return readThroughClaude<LinearIssue | null>(null, async (call, workspace) => {
    // An issue key such as ENG-1 can exist in this workspace too.
    if (workspaceId && workspaceId !== 'all' && workspaceId !== workspace.id) {
      return null
    }
    const { items } = parseClaudeLinearPage(
      await call('RetrieveEntities', {
        entities: [{ type: 'Issue', id }],
        selectByType: {
          Issue: {
            ...ISSUE_FIELDS,
            description: true,
            subIssues: {
              select: { identifier: true, title: true, url: true, status: true, statusType: true }
            }
          }
        }
      }),
      'entities',
      (row) => parseClaudeLinearIssue(row, workspace)
    )
    return items[0] ?? null
  })
}

export function searchClaudeLinearIssues(query: string, limit: number): Promise<LinearIssue[]> {
  const term = query.trim().slice(0, 200)
  return readThroughClaude<LinearIssue[]>([], async (call, workspace) =>
    term
      ? parseClaudeLinearPage(
          await call('SearchEntities', {
            queries: [term],
            entityType: 'Issue',
            selectByType: { Issue: ISSUE_FIELDS }
          }),
          'results',
          (row) => parseClaudeLinearIssue(row, workspace)
        ).items.slice(0, limit)
      : []
  )
}

/** The first 100 comments only. */
export function getClaudeLinearComments(issueId: string): Promise<LinearComment[]> {
  return readThroughClaude<LinearComment[]>([], async (call) =>
    parseClaudeLinearComments(
      await call('RetrieveEntities', {
        entities: [{ type: 'Issue', id: issueId }],
        selectByType: {
          Issue: {
            comments: {
              limit: 100,
              select: { body: true, createdAt: true, author: true, authorName: true }
            }
          }
        }
      })
    )
  )
}
