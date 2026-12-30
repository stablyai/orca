import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { GitHubProjectRow } from '../../../../../shared/github/projects/project-types'
import type { GitHubProjectMutationResult } from '../../../../../shared/github/projects/project-result-types'
import { translate } from '@/i18n/i18n'
import { gitHubSlugApiForTarget } from '../../../runtime/repository-github/github-slug-owner-api'
import { runtimeTargetForProjectRowOwner } from './github-project-row-owner'
import { projectViewCacheKeyTarget } from '../cache/cache-identity'
import {
  applyRowPatch,
  parseSlugAndNumber,
  undoRowContentEdit,
  type ProjectRowContentEdit
} from './project-cache'

// In start order, so a refused edit can also be taken out of the edits made after it.
const pendingEdits: ProjectRowContentEdit[] = []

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
    const nextContent = { ...previousRow.content }
    if (updates.title !== undefined) {
      nextContent.title = updates.title
    }
    if (updates.body !== undefined) {
      nextContent.body = updates.body
    }
    if (updates.addLabels || updates.removeLabels) {
      const next = new Map(nextContent.labels.map((l) => [l.name, l]))
      for (const name of updates.addLabels ?? []) {
        if (!next.has(name)) {
          next.set(name, { name, color: '808080' })
        }
      }
      for (const name of updates.removeLabels ?? []) {
        next.delete(name)
      }
      nextContent.labels = Array.from(next.values())
    }
    if (updates.addAssignees || updates.removeAssignees) {
      const next = new Map(nextContent.assignees.map((u) => [u.login, u]))
      for (const login of updates.addAssignees ?? []) {
        if (!next.has(login)) {
          next.set(login, { login, name: null, avatarUrl: null })
        }
      }
      for (const login of updates.removeAssignees ?? []) {
        next.delete(login)
      }
      nextContent.assignees = Array.from(next.values())
    }
    const optimisticRow: GitHubProjectRow = { ...previousRow, content: nextContent }
    applyRowPatch(set, cacheKey, rowId, optimisticRow)

    // Labels/assignees use issue endpoints for both kinds; title/body require PR-versus-issue endpoints.
    let envelope: GitHubProjectMutationResult = { ok: true }
    const { body, baseBody, unconfirmedBodies } = updates
    const descriptionUpdate = { body, baseBody, unconfirmedBodies }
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
    const edit = { cacheKey, rowId, before: previousRow.content, edited: nextContent }
    pendingEdits.push(edit)
    try {
      if (
        previousRow.itemType === 'PULL_REQUEST' &&
        (updates.title !== undefined || updates.body !== undefined)
      ) {
        const args = {
          owner,
          repo,
          host: table.project.host,
          number,
          updates: {
            ...(updates.title !== undefined ? { title: updates.title } : {}),
            ...(updates.body !== undefined ? descriptionUpdate : {})
          }
        }
        const prRes = await gitHubSlugApiForTarget(target).updatePullRequestBySlug({
          ...args,
          wakeWslDistro: true
        })
        envelope = prRes
      }
      if (
        envelope.ok &&
        (updates.addLabels?.length ||
          updates.removeLabels?.length ||
          updates.addAssignees?.length ||
          updates.removeAssignees?.length ||
          (previousRow.itemType === 'ISSUE' &&
            (updates.title !== undefined || updates.body !== undefined)))
      ) {
        const args = {
          owner,
          repo,
          host: table.project.host,
          number,
          updates: {
            ...(previousRow.itemType === 'ISSUE' && updates.title !== undefined
              ? { title: updates.title }
              : {}),
            ...(previousRow.itemType === 'ISSUE' && updates.body !== undefined
              ? descriptionUpdate
              : {}),
            ...(updates.addLabels ? { addLabels: updates.addLabels } : {}),
            ...(updates.removeLabels ? { removeLabels: updates.removeLabels } : {}),
            ...(updates.addAssignees ? { addAssignees: updates.addAssignees } : {}),
            ...(updates.removeAssignees ? { removeAssignees: updates.removeAssignees } : {})
          }
        }
        const issueRes = await gitHubSlugApiForTarget(target).updateIssueBySlug({
          ...args,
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
