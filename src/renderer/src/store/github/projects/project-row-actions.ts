import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { GitHubProjectRow } from '../../../../../shared/github/projects/project-types'
import type { GitHubProjectMutationResult } from '../../../../../shared/github/projects/project-result-types'
import { translate } from '@/i18n/i18n'
import { gitHubSlugApiForTarget } from '../../../runtime/repository-github/github-slug-owner-api'
import { runtimeTargetForProjectRowOwner } from './github-project-row-owner'
import { projectViewCacheKeyTarget } from '../cache/cache-identity'
import { applyRowPatch, parseSlugAndNumber } from './project-cache'

function rollbackPreservingIssueType(
  set: AppStoreSet,
  get: AppStoreGet,
  cacheKey: string,
  rowId: string,
  previousRow: GitHubProjectRow
): void {
  const current = get().projectViewCache[cacheKey]?.data?.rows.find((r) => r.id === rowId)
  if (!current) {
    return
  }
  applyRowPatch(set, cacheKey, rowId, {
    ...previousRow,
    content: { ...previousRow.content, issueType: current.content.issueType }
  })
}

type PendingIssueType = {
  tail: Promise<unknown>
  confirmed: GitHubProjectRow['content']['issueType']
  revision: number
  inFlight: number
}

const pendingIssueTypesByStore = new WeakMap<AppStoreGet, Map<string, PendingIssueType>>()

function runSerializedIssueTypePatch(
  set: AppStoreSet,
  get: AppStoreGet,
  cacheKey: string,
  rowId: string,
  row: GitHubProjectRow,
  issueType: GitHubProjectRow['content']['issueType'],
  execute: () => Promise<GitHubProjectMutationResult>
): Promise<GitHubProjectMutationResult> {
  let byRow = pendingIssueTypesByStore.get(get)
  if (!byRow) {
    byRow = new Map()
    pendingIssueTypesByStore.set(get, byRow)
  }
  const pendingKey = `${cacheKey}\u0000${rowId}`
  const pending: PendingIssueType = byRow.get(pendingKey) ?? {
    tail: Promise.resolve(),
    confirmed: row.content.issueType,
    revision: 0,
    inFlight: 0
  }
  const revision = ++pending.revision
  const prevTail = pending.tail
  pending.inFlight += 1
  byRow.set(pendingKey, pending)
  const optimistic: GitHubProjectRow = { ...row, content: { ...row.content, issueType } }
  applyRowPatch(set, cacheKey, rowId, optimistic)

  const rollback = (): void => {
    const current = get().projectViewCache[cacheKey]?.data?.rows.find((r) => r.id === rowId)
    if (
      !current ||
      pending.revision !== revision ||
      current.content.issueType !== optimistic.content.issueType
    ) {
      return
    }
    applyRowPatch(set, cacheKey, rowId, {
      ...current,
      content: { ...current.content, issueType: pending.confirmed }
    })
  }

  const run = (async (): Promise<GitHubProjectMutationResult> => {
    await prevTail
    try {
      const res = await execute()
      if (res.ok) {
        pending.confirmed = issueType
      } else {
        rollback()
      }
      return res
    } catch (error) {
      rollback()
      throw error
    } finally {
      pending.inFlight -= 1
      if (pending.inFlight === 0 && byRow.get(pendingKey) === pending) {
        byRow.delete(pendingKey)
      }
    }
  })()
  pending.tail = run.catch(() => {})
  return run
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
        rollbackPreservingIssueType(set, get, cacheKey, rowId, previousRow)
      }
      settle(envelope.ok)
      return envelope
    } catch (error) {
      settle(false)
      rollbackPreservingIssueType(set, get, cacheKey, rowId, previousRow)
      throw error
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
    return runSerializedIssueTypePatch(set, get, cacheKey, rowId, row, issueType, () =>
      gitHubSlugApiForTarget(target).updateIssueTypeBySlug({ ...args, wakeWslDistro: true })
    )
  }
})
