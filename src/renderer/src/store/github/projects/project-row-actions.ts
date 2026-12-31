import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { GitHubProjectRow } from '../../../../../shared/github/projects/project-types'
import type { GitHubProjectMutationResult } from '../../../../../shared/github/projects/project-result-types'
import { translate } from '@/i18n/i18n'
import { gitHubSlugApiForTarget } from '../../../runtime/repository-github/github-slug-owner-api'
import { runtimeTargetForProjectRowOwner } from './github-project-row-owner'
import type { ProjectRowContentUpdate } from './project-row-content'
import { projectViewCacheKeyTarget } from '../cache/cache-identity'
import {
  applyRowPatch,
  parseSlugAndNumber,
  undoRowContentEdit,
  type ProjectRowContentEdit
} from './project-cache'

// In start order, so a refused edit can also be taken out of the edits made after it.
const pendingEdits: ProjectRowContentEdit[] = []

function editList<T>(
  items: readonly T[],
  nameOf: (item: T) => string,
  create: (name: string) => T,
  { add, remove }: { add?: string[]; remove?: string[] }
): T[] {
  const next = new Map(items.map((item) => [nameOf(item), item]))
  for (const name of add ?? []) {
    if (!next.has(name)) {
      next.set(name, create(name))
    }
  }
  for (const name of remove ?? []) {
    next.delete(name)
  }
  return Array.from(next.values())
}

function editedRowContent(
  content: GitHubProjectRow['content'],
  updates: ProjectRowContentUpdate
): GitHubProjectRow['content'] {
  const { title, body, addLabels, removeLabels, addAssignees, removeAssignees } = updates
  const next = { ...content }
  if (title !== undefined) {
    next.title = title
  }
  if (body !== undefined) {
    next.body = body
  }
  if (addLabels || removeLabels) {
    next.labels = editList(
      content.labels,
      (label) => label.name,
      (name) => ({ name, color: '808080' }),
      { add: addLabels, remove: removeLabels }
    )
  }
  if (addAssignees || removeAssignees) {
    next.assignees = editList(
      content.assignees,
      (user) => user.login,
      (login) => ({ login, name: null, avatarUrl: null }),
      { add: addAssignees, remove: removeAssignees }
    )
  }
  return next
}

/** Labels/assignees use issue endpoints for both kinds; title/body require PR-versus-issue endpoints. Null sends nothing. */
function splitByEndpoint(itemType: GitHubProjectRow['itemType'], updates: ProjectRowContentUpdate) {
  const { title, body, baseBody, unconfirmedBodies } = updates
  const { addLabels, removeLabels, addAssignees, removeAssignees } = updates
  const hasText = title !== undefined || body !== undefined
  const text = {
    ...(title !== undefined ? { title } : {}),
    ...(body !== undefined ? { body, baseBody, unconfirmedBodies } : {})
  }
  const isIssue = itemType === 'ISSUE'
  const hasIssueUpdates =
    addLabels?.length ||
    removeLabels?.length ||
    addAssignees?.length ||
    removeAssignees?.length ||
    (isIssue && hasText)
  return {
    pullRequestUpdates: itemType === 'PULL_REQUEST' && hasText ? text : null,
    issueUpdates: hasIssueUpdates
      ? {
          ...(isIssue ? text : {}),
          ...(addLabels ? { addLabels } : {}),
          ...(removeLabels ? { removeLabels } : {}),
          ...(addAssignees ? { addAssignees } : {}),
          ...(removeAssignees ? { removeAssignees } : {})
        }
      : null
  }
}

export const createProjectRowActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'patchProjectIssueOrPr' | 'patchProjectRowIssueType'> => ({
  patchProjectIssueOrPr: async (cacheKey, rowId, updates) => {
    const state = get()
    const entry = state.projectViewCache[cacheKey]
    const table = entry?.data
    if (!table) {
      return {
        ok: false,
        error: {
          type: 'unknown',
          message: translate('auto.store.slices.github.a967f23983', 'Project view not loaded')
        }
      }
    }
    const rowIndex = table.rows.findIndex((r) => r.id === rowId)
    if (rowIndex === -1) {
      return {
        ok: false,
        error: {
          type: 'unknown',
          message: translate('auto.store.slices.github.f963485d37', 'Row not found')
        }
      }
    }
    const previousRow = table.rows[rowIndex]
    const { owner, repo, number } = parseSlugAndNumber(previousRow) ?? {}
    if (!owner || !repo || !number) {
      return {
        ok: false,
        error: {
          type: 'validation_error',
          message: translate(
            'auto.store.slices.github.87020f6605',
            'Row has no owner/repo/number — cannot patch underlying item'
          )
        }
      }
    }
    const nextContent = editedRowContent(previousRow.content, updates)
    const optimisticRow: GitHubProjectRow = { ...previousRow, content: nextContent }
    applyRowPatch(set, cacheKey, rowId, optimisticRow)

    // Why: slug-only Project rows have no registered Orca repo, so fall back to the view source in the cache key, not the focused host.
    const target = runtimeTargetForProjectRowOwner(
      get(),
      owner,
      repo,
      table.project.host,
      projectViewCacheKeyTarget(cacheKey)
    )
    const settle = get().githubTaskCache.projectOperation(
      previousRow,
      table.project.host,
      target,
      updates
    )
    const { pullRequestUpdates, issueUpdates } = splitByEndpoint(previousRow.itemType, updates)
    const address = { owner, repo, host: table.project.host, number }
    const edit = { cacheKey, rowId, before: previousRow.content, edited: nextContent }
    pendingEdits.push(edit)
    let envelope: GitHubProjectMutationResult = { ok: true }
    try {
      if (pullRequestUpdates) {
        envelope = await gitHubSlugApiForTarget(target).updatePullRequestBySlug({
          ...address,
          updates: pullRequestUpdates,
          wakeWslDistro: true
        })
      }
      if (envelope.ok && issueUpdates) {
        const issueRes = await gitHubSlugApiForTarget(target).updateIssueBySlug({
          ...address,
          updates: issueUpdates,
          wakeWslDistro: true
        })
        const savedIssueBody = previousRow.itemType === 'ISSUE' && updates.body !== undefined
        envelope = issueRes.ok && !savedIssueBody ? envelope : issueRes
      }
      if (!envelope.ok) {
        undoRowContentEdit(set, get, edit, pendingEdits)
      }
      settle(envelope.ok)
      return envelope
    } catch (error) {
      settle(false)
      undoRowContentEdit(set, get, edit, pendingEdits)
      throw error
    } finally {
      pendingEdits.splice(pendingEdits.indexOf(edit), 1)
    }
  },

  patchProjectRowIssueType: async (cacheKey, rowId, issueType) => {
    const state = get()
    const entry = state.projectViewCache[cacheKey]
    const table = entry?.data
    if (!table) {
      return {
        ok: false,
        error: {
          type: 'unknown',
          message: translate('auto.store.slices.github.a967f23983', 'Project view not loaded')
        }
      }
    }
    const row = table.rows.find((r) => r.id === rowId)
    if (!row) {
      return {
        ok: false,
        error: {
          type: 'unknown',
          message: translate('auto.store.slices.github.f963485d37', 'Row not found')
        }
      }
    }
    if (row.itemType !== 'ISSUE') {
      return {
        ok: false,
        error: {
          type: 'validation_error',
          message: translate(
            'auto.store.slices.github.83f9b126ad',
            'Issue Type can only be set on Issues.'
          )
        }
      }
    }
    const { owner, repo, number } = parseSlugAndNumber(row) ?? {}
    if (!owner || !repo || !number) {
      return {
        ok: false,
        error: {
          type: 'validation_error',
          message: translate('auto.store.slices.github.683a21264b', 'Row has no owner/repo/number.')
        }
      }
    }
    const previousRow = row
    const optimistic: GitHubProjectRow = {
      ...previousRow,
      content: { ...previousRow.content, issueType }
    }
    applyRowPatch(set, cacheKey, rowId, optimistic)
    // Why: slug-only Project rows belong to the host that loaded the view, which may differ from the now-focused host.
    const target = runtimeTargetForProjectRowOwner(
      get(),
      owner,
      repo,
      table.project.host,
      projectViewCacheKeyTarget(cacheKey)
    )
    const args = {
      owner,
      repo,
      host: table.project.host,
      number,
      issueTypeId: issueType?.id ?? null
    }
    const restoreIssueType = (): void => {
      const current = get().projectViewCache[cacheKey]?.data?.rows.find((r) => r.id === rowId)
      // A newer edit or refetch owns the value once it differs from ours.
      if (current?.content.issueType !== issueType) {
        return
      }
      applyRowPatch(set, cacheKey, rowId, {
        ...current,
        content: { ...current.content, issueType: previousRow.content.issueType }
      })
    }
    try {
      const res = await gitHubSlugApiForTarget(target).updateIssueTypeBySlug({
        ...args,
        wakeWslDistro: true
      })
      if (!res.ok) {
        restoreIssueType()
      }
      return res
    } catch (error) {
      restoreIssueType()
      throw error
    }
  }
})
