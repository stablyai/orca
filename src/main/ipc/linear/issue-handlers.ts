import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { getIssue, searchIssues } from '../../linear/issues/linear-issue-lookups'
import { listIssues, type LinearListFilter } from '../../linear/issues/linear-issue-listing'
import { createIssue, updateIssue } from '../../linear/issues/linear-issue-mutations'
import { addIssueComment, getIssueComments } from '../../linear/issues/linear-issue-comments'
import { normalizeWorkspaceId, normalizeWorkspaceSelection } from './ipc-args'
import { clampLinearIssueListLimit } from '../../../shared/linear/issue-read-limits'
import { optionalParsedLinearIssueAttributeFilter } from '../../../shared/linear/issue-attribute-filter'
import type { LinearIssueUpdate } from '../../../shared/work-items/issue-mutation-types'
import type { LinearWorkspaceSelection } from '../../../shared/linear/workspace-types'

const VALID_FILTERS = new Set<LinearListFilter>(['assigned', 'created', 'all', 'completed'])

export function registerLinearIssueHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle(
    'linear:searchIssues',
    async (
      _event,
      args: { query: string; limit?: number; workspaceId?: LinearWorkspaceSelection }
    ) => {
      if (typeof args?.query !== 'string') {
        return []
      }
      const limit = Math.min(Math.max(1, args.limit ?? 20), 50)
      return searchIssues(args.query, limit, normalizeWorkspaceSelection(args.workspaceId))
    }
  )

  ipc.handle(
    'linear:listIssues',
    async (
      _event,
      args?: {
        filter?: LinearListFilter
        limit?: number
        workspaceId?: LinearWorkspaceSelection
        attributeFilter?: unknown
      }
    ) => {
      const filter = VALID_FILTERS.has(args?.filter as LinearListFilter)
        ? (args!.filter as LinearListFilter)
        : undefined
      const limit = clampLinearIssueListLimit(args?.limit)
      // Reject malformed filters; normalizing to empty would silently broaden results.
      const attributeFilter =
        args && 'attributeFilter' in args && args.attributeFilter !== undefined
          ? optionalParsedLinearIssueAttributeFilter(args.attributeFilter)
          : undefined
      return listIssues(filter, limit, normalizeWorkspaceSelection(args?.workspaceId), {
        attributeFilter
      })
    }
  )

  ipc.handle(
    'linear:createIssue',
    async (
      _event,
      args: {
        teamId: string
        title: string
        description?: string
        workspaceId?: string
        parentIssueId?: string
        projectId?: string | null
        stateId?: string
        priority?: number
        assigneeId?: string | null
        labelIds?: string[]
        templateId?: string
        useDefaultTemplate?: boolean
      }
    ) => {
      if (typeof args?.teamId !== 'string' || !args.teamId.trim()) {
        return { ok: false, error: 'Team ID is required' }
      }
      if (typeof args?.title !== 'string' || !args.title.trim()) {
        return { ok: false, error: 'Title is required' }
      }
      if (
        args.priority !== undefined &&
        (!Number.isInteger(args.priority) || args.priority < 0 || args.priority > 4)
      ) {
        return { ok: false, error: 'Invalid priority' }
      }
      if (
        args.labelIds !== undefined &&
        (!Array.isArray(args.labelIds) ||
          !args.labelIds.every((id) => typeof id === 'string' && id.trim()))
      ) {
        return { ok: false, error: 'Invalid label IDs' }
      }
      if (
        args.templateId !== undefined &&
        (typeof args.templateId !== 'string' || !args.templateId.trim())
      ) {
        return { ok: false, error: 'Invalid template ID' }
      }
      if (args.useDefaultTemplate !== undefined && typeof args.useDefaultTemplate !== 'boolean') {
        return { ok: false, error: 'Invalid default template flag' }
      }
      if (args.templateId?.trim() && args.useDefaultTemplate === true) {
        return { ok: false, error: 'Use either a template ID or the default template, not both' }
      }
      if (
        args.projectId !== undefined &&
        args.projectId !== null &&
        (typeof args.projectId !== 'string' || !args.projectId.trim())
      ) {
        return { ok: false, error: 'Invalid project ID' }
      }
      if (
        args.assigneeId !== undefined &&
        args.assigneeId !== null &&
        (typeof args.assigneeId !== 'string' || !args.assigneeId.trim())
      ) {
        return { ok: false, error: 'Invalid assignee ID' }
      }
      const projectId =
        args.projectId === undefined
          ? undefined
          : args.projectId === null
            ? null
            : args.projectId.trim()
      const assigneeId =
        args.assigneeId === undefined
          ? undefined
          : args.assigneeId === null
            ? null
            : args.assigneeId.trim()
      return createIssue(
        args.teamId.trim(),
        args.title.trim(),
        typeof args.description === 'string'
          ? args.description === ''
            ? ''
            : args.description.trim() || undefined
          : undefined,
        normalizeWorkspaceId(args.workspaceId),
        {
          parentId: typeof args.parentIssueId === 'string' ? args.parentIssueId.trim() : undefined,
          ...(projectId !== undefined ? { projectId } : {}),
          stateId: typeof args.stateId === 'string' ? args.stateId.trim() : undefined,
          priority: typeof args.priority === 'number' ? args.priority : undefined,
          ...(assigneeId !== undefined ? { assigneeId } : {}),
          labelIds: Array.isArray(args.labelIds) ? args.labelIds.map((id) => id.trim()) : undefined,
          templateId: typeof args.templateId === 'string' ? args.templateId.trim() : undefined,
          useDefaultTemplate:
            typeof args.useDefaultTemplate === 'boolean' ? args.useDefaultTemplate : undefined
        }
      )
    }
  )

  ipc.handle('linear:getIssue', async (_event, args: { id: string; workspaceId?: string }) => {
    if (typeof args?.id !== 'string' || !args.id.trim()) {
      return null
    }
    return getIssue(args.id.trim(), normalizeWorkspaceId(args.workspaceId))
  })

  ipc.handle(
    'linear:updateIssue',
    async (_event, args: { id: string; updates: LinearIssueUpdate; workspaceId?: string }) => {
      if (typeof args?.id !== 'string' || !args.id.trim()) {
        return { ok: false, error: 'Issue ID is required' }
      }
      // Validate untyped IPC updates before the SDK sees malformed primitives.
      if (!args.updates || typeof args.updates !== 'object') {
        return { ok: false, error: 'Updates object is required' }
      }
      const u = args.updates
      if (u.stateId !== undefined && (typeof u.stateId !== 'string' || !u.stateId.trim())) {
        return { ok: false, error: 'Invalid state ID' }
      }
      if (u.title !== undefined && (typeof u.title !== 'string' || !u.title.trim())) {
        return { ok: false, error: 'Title is required' }
      }
      if (u.description !== undefined && typeof u.description !== 'string') {
        return { ok: false, error: 'Description must be a string' }
      }
      if (
        u.priority !== undefined &&
        (!Number.isInteger(u.priority) || u.priority < 0 || u.priority > 4)
      ) {
        return { ok: false, error: 'Priority must be an integer 0-4' }
      }
      if (
        u.estimate !== undefined &&
        u.estimate !== null &&
        (!Number.isInteger(u.estimate) || u.estimate < 0)
      ) {
        return { ok: false, error: 'Estimate must be a non-negative integer' }
      }
      if (
        u.labelIds !== undefined &&
        (!Array.isArray(u.labelIds) || !u.labelIds.every((id: unknown) => typeof id === 'string'))
      ) {
        return { ok: false, error: 'Label IDs must be an array of strings' }
      }
      if (
        u.projectId !== undefined &&
        u.projectId !== null &&
        (typeof u.projectId !== 'string' || !u.projectId.trim())
      ) {
        return { ok: false, error: 'Invalid project ID' }
      }
      return updateIssue(args.id.trim(), args.updates, normalizeWorkspaceId(args.workspaceId))
    }
  )

  ipc.handle(
    'linear:addIssueComment',
    async (_event, args: { issueId: string; body: string; workspaceId?: string }) => {
      if (typeof args?.issueId !== 'string' || !args.issueId.trim()) {
        return { ok: false, error: 'Issue ID is required' }
      }
      if (!args.body?.trim()) {
        return { ok: false, error: 'Comment body is required' }
      }
      return addIssueComment(
        args.issueId.trim(),
        args.body.trim(),
        normalizeWorkspaceId(args.workspaceId)
      )
    }
  )

  ipc.handle(
    'linear:issueComments',
    async (_event, args: { issueId: string; workspaceId?: string }) => {
      if (typeof args?.issueId !== 'string' || !args.issueId.trim()) {
        return []
      }
      return getIssueComments(args.issueId.trim(), normalizeWorkspaceId(args.workspaceId))
    }
  )
}
