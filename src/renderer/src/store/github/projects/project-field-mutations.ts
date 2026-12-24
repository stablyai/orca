import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type {
  GitHubProjectFieldMutationValue,
  GitHubProjectFieldValue,
  GitHubProjectRow,
  GitHubProjectTable,
  GitHubProjectView
} from '../../../../../shared/github/projects/project-types'
import type { GitHubProjectMutationResult } from '../../../../../shared/github/projects/project-result-types'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { projectViewCacheKeyTarget, projectViewSourceScope } from '../cache/cache-identity'
import { applyRowPatch, optimisticFieldValueFromMutation } from './project-cache'
import {
  githubProjectHost,
  githubProjectIdentityKey
} from '../../../../../shared/github/projects/project-identity'
import { inflightProjectViewRequests } from '../requests/request-coordination'

export function createProjectFieldActions(
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
) {
  // Serialize each field so rapid board moves reach GitHub in user order.
  type FieldWrite = {
    projectScope: string
    tail: Promise<GitHubProjectMutationResult> | null
    confirmed: GitHubProjectFieldValue | undefined
    revisionsByCache: Map<string, number>
    baselineViewsByCache: Map<string, GitHubProjectView>
  }
  const pending = new Map<string, FieldWrite>()

  const mutate = async (
    table: GitHubProjectTable,
    cacheKey: string,
    row: GitHubProjectRow,
    fieldId: string,
    value: GitHubProjectFieldMutationValue | null,
    write: FieldWrite
  ): Promise<GitHubProjectMutationResult> => {
    const revision = (write.revisionsByCache.get(cacheKey) ?? 0) + 1
    write.revisionsByCache.set(cacheKey, revision)
    const rowId = row.id
    const next = value ? optimisticFieldValueFromMutation(table, fieldId, value) : null
    const fields = { ...row.fieldValuesByFieldId }
    if (next) {
      fields[fieldId] = next
    } else {
      delete fields[fieldId]
    }
    applyRowPatch(set, cacheKey, rowId, { ...row, fieldValuesByFieldId: fields })
    const target = projectViewCacheKeyTarget(cacheKey)
    const args = { projectId: table.project.id, host: table.project.host, itemId: rowId, fieldId }
    let result: GitHubProjectMutationResult
    try {
      await write.tail?.catch(() => undefined)
      result = value
        ? target.kind === 'environment'
          ? await callRuntimeRpc<GitHubProjectMutationResult>(
              target,
              'github.project.updateItemField',
              { ...args, value },
              { timeoutMs: 30_000 }
            )
          : await window.api.gh.updateProjectItemField({ ...args, value, wakeWslDistro: true })
        : target.kind === 'environment'
          ? await callRuntimeRpc<GitHubProjectMutationResult>(
              target,
              'github.project.clearItemField',
              args,
              { timeoutMs: 30_000 }
            )
          : await window.api.gh.clearProjectItemField({ ...args, wakeWslDistro: true })
    } catch (error) {
      result = {
        ok: false,
        error: {
          type: 'unknown',
          message:
            error instanceof Error
              ? error.message
              : translate('projectField.updateFailed', 'Failed to update project field')
        }
      }
    }
    if (result.ok) {
      write.confirmed = next ?? undefined
      const projectScope = write.projectScope
      for (const key of inflightProjectViewRequests.keys()) {
        if (key.startsWith(projectScope)) {
          inflightProjectViewRequests.delete(key)
        }
      }
      set((state) => {
        let updated: AppState['projectViewCache'] | undefined
        for (const [key, entry] of Object.entries(state.projectViewCache)) {
          if (!key.startsWith(`github-project:${projectScope}`) || entry.fetchedAt === 0) {
            continue
          }
          const query = entry.queryOverride ?? entry.viewFilter ?? entry.data?.selectedView.filter
          const affected = entry.error
            ? entry.error.type === 'too_large' && query !== ''
            : key !== cacheKey || Boolean(query)
          if (!affected) {
            continue
          }
          updated ??= { ...state.projectViewCache }
          updated[key] = { ...entry, fetchedAt: 0 }
        }
        return updated ? { projectViewCache: updated } : state
      })
    } else {
      const currentTable = get().projectViewCache[cacheKey]?.data
      const current = currentTable?.rows.find((item) => item.id === rowId)
      // A refresh owns its new value; rollback only our field and preserve concurrent content edits.
      if (
        current &&
        write.revisionsByCache.get(cacheKey) === revision &&
        currentTable?.selectedView === table.selectedView &&
        current.fieldValuesByFieldId[fieldId] === (next ?? undefined)
      ) {
        const restored = { ...current.fieldValuesByFieldId }
        if (write.confirmed) {
          restored[fieldId] = write.confirmed
        } else {
          delete restored[fieldId]
        }
        applyRowPatch(set, cacheKey, rowId, { ...current, fieldValuesByFieldId: restored })
      }
    }
    return result
  }

  const enqueue = (
    cacheKey: string,
    rowId: string,
    fieldId: string,
    value: GitHubProjectFieldMutationValue | null
  ): Promise<GitHubProjectMutationResult> => {
    const table = get().projectViewCache[cacheKey]?.data
    const row = table?.rows.find((item) => item.id === rowId)
    if (!table || !row) {
      return Promise.resolve<GitHubProjectMutationResult>({
        ok: false,
        error: {
          type: 'unknown',
          message: table
            ? translate('auto.store.slices.github.f963485d37', 'Row not found')
            : translate('auto.store.slices.github.a967f23983', 'Project view not loaded')
        }
      })
    }
    const sourceScope = projectViewSourceScope(projectViewCacheKeyTarget(cacheKey))
    const key = JSON.stringify([
      sourceScope,
      githubProjectHost(table.project.host).toLowerCase(),
      table.project.id,
      rowId,
      fieldId
    ])
    const current = row.fieldValuesByFieldId[fieldId]
    const write = pending.get(key) ?? {
      projectScope: `${sourceScope}:${githubProjectIdentityKey(table.project)}:`,
      tail: null,
      revisionsByCache: new Map<string, number>(),
      confirmed: current,
      baselineViewsByCache: new Map([[cacheKey, table.selectedView]])
    }
    if (
      write.baselineViewsByCache.has(cacheKey) &&
      write.baselineViewsByCache.get(cacheKey) !== table.selectedView
    ) {
      write.confirmed = current
    }
    write.baselineViewsByCache.set(cacheKey, table.selectedView)
    const request = mutate(table, cacheKey, row, fieldId, value, write)
    write.tail = request
    pending.set(key, write)
    const cleanup = (): void => {
      if (pending.get(key)?.tail === request) {
        pending.delete(key)
      }
    }
    void request.then(cleanup, cleanup)
    return request
  }
  const actions: Pick<GitHubSlice, 'updateProjectFieldValue' | 'clearProjectFieldValue'> = {
    updateProjectFieldValue: (cacheKey, rowId, fieldId, value) =>
      enqueue(cacheKey, rowId, fieldId, value),
    clearProjectFieldValue: (cacheKey, rowId, fieldId) => enqueue(cacheKey, rowId, fieldId, null)
  }
  function pendingWriteFor(requestKey: string) {
    for (const write of pending.values()) {
      if (requestKey.startsWith(write.projectScope)) {
        return write.tail
      }
    }
    return null
  }
  return { actions, pendingWriteFor }
}
