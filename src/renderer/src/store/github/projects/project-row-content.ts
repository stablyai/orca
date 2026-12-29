import { getGitHubLabelColor } from '../../../../../shared/github/work-items/label-colors'
import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { GitHubProjectRow } from '../../../../../shared/github/projects/project-types'
import type { GitHubDescriptionEdit } from '../../../../../shared/work-items/issue-mutation-types'
import { applyRowPatch } from './project-cache'

export type ProjectRowContentUpdate = GitHubDescriptionEdit & {
  title?: string
  body?: string
  addLabels?: string[]
  removeLabels?: string[]
  addAssignees?: string[]
  removeAssignees?: string[]
}

export type ProjectRowContentPatch = {
  title?: string
  body?: string
  state?: 'open' | 'closed' | 'merged' | 'draft'
  labels?: string[]
  labelColors?: Record<string, string>
  assignees?: string[]
}

/** Synchronous optimistic row edit; the async project row mutations load on first use. */
export const createProjectRowContentAction = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'patchProjectRowContent'> => ({
  patchProjectRowContent: (cacheKey, rowId, patch) => {
    const state = get()
    const entry = state.projectViewCache[cacheKey]
    const table = entry?.data
    if (!table) {
      return
    }
    const previousRow = table.rows.find((r) => r.id === rowId)
    if (!previousRow) {
      return
    }
    const nextRow = patchGitHubProjectRowContent(previousRow, patch)
    applyRowPatch(set, cacheKey, rowId, nextRow)
  }
})

export function patchGitHubProjectRowContent(
  previousRow: GitHubProjectRow,
  patch: ProjectRowContentPatch
): GitHubProjectRow {
  const nextContent = { ...previousRow.content }
  if (patch.title !== undefined) {
    nextContent.title = patch.title
  }
  if (patch.body !== undefined) {
    nextContent.body = patch.body
  }
  if (patch.state !== undefined) {
    // ProjectV2 uses uppercase state enums while dialog uses lowercase; normalize optimistic patches.
    nextContent.state = patch.state.toUpperCase()
  }
  if (patch.labels !== undefined) {
    const existingByName = new Map(previousRow.content.labels.map((l) => [l.name, l]))
    nextContent.labels = patch.labels.map((name) => {
      const color = getGitHubLabelColor(patch.labelColors, name)
      const existing = existingByName.get(name)
      return !existing
        ? { name, color: color ?? '808080' }
        : color && existing.color !== color
          ? { ...existing, color }
          : existing
    })
  }
  if (patch.assignees !== undefined) {
    const existingByLogin = new Map(previousRow.content.assignees.map((u) => [u.login, u]))
    nextContent.assignees = patch.assignees.map(
      (login) => existingByLogin.get(login) ?? { login, name: null, avatarUrl: null }
    )
  }
  const nextRow: GitHubProjectRow = { ...previousRow, content: nextContent }
  return nextRow
}
