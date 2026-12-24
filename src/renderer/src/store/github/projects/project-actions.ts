import { translate } from '@/i18n/i18n'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubSlice, ProjectViewLoadResult } from '../github-slice-contract'
import type { GetProjectViewTableResult } from '../../../../../shared/github/projects/project-result-types'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import {
  projectViewCacheKey,
  projectViewRequestKey,
  projectViewSourceScope
} from '../cache/cache-identity'
import { withBoundedCacheEntry, WORK_ITEMS_CACHE_TTL } from '../cache/cache-policy'
import {
  acquireProviderRequestSlot as acquireWorkItemSlot,
  inflightProjectViewRequests,
  nextProviderRequestId,
  ownsInflightRequest,
  releaseProviderRequestSlot as releaseWorkItemSlot
} from '../requests/request-coordination'
import { createProjectFieldActions } from './project-field-mutations'

export const createProjectActions = (
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<
  GitHubSlice,
  'fetchProjectViewTable' | 'updateProjectFieldValue' | 'clearProjectFieldValue'
> => {
  const { actions, pendingWriteFor } = createProjectFieldActions(set, get)
  const fetchProjectViewTable: GitHubSlice['fetchProjectViewTable'] = async (
    target,
    args,
    options
  ) => {
    const sourceScope = projectViewSourceScope(target)
    const requestKey = projectViewRequestKey(args, sourceScope)

    // Fast path: a caller-supplied `viewId` gives the resolved cache key up front, so serve a fresh entry directly.
    const maybeKnownKey = args.viewId
      ? projectViewCacheKey(
          args.ownerType,
          args.owner,
          args.projectNumber,
          args.viewId,
          args.queryOverride,
          sourceScope,
          args.host
        )
      : null
    if (!options?.force && !options?.noCache && maybeKnownKey) {
      const cached = get().projectViewCache[maybeKnownKey]
      if (cached?.data && !cached.error && Date.now() - cached.fetchedAt < WORK_ITEMS_CACHE_TTL) {
        return { ok: true, data: cached.data }
      }
    }

    let waitedForUpgrade = false
    for (;;) {
      const write = pendingWriteFor(requestKey)
      if (write) {
        await write
        continue
      }
      const existing = inflightProjectViewRequests.get(requestKey)
      if (!existing) {
        break
      }
      // Forced callers must await weaker in-flight work then refetch, like fetchWorkItems.
      if (!options?.force || existing.force) {
        return existing.promise
      }
      // Wait only once for weaker work so peers share upgrades without starvation.
      if (waitedForUpgrade) {
        break
      }
      waitedForUpgrade = true
      await existing.promise.catch(() => {})
    }

    const requestId = nextProviderRequestId()
    const request = (async (): Promise<ProjectViewLoadResult> => {
      await acquireWorkItemSlot()
      let envelope: GetProjectViewTableResult
      try {
        envelope =
          target.kind === 'environment'
            ? await callRuntimeRpc<GetProjectViewTableResult>(
                target,
                'github.project.viewTable',
                args,
                { timeoutMs: 60_000 }
              )
            : await window.api.gh.getProjectViewTable(args)
      } catch (err) {
        envelope = {
          ok: false,
          error: {
            type: 'unknown',
            message:
              err instanceof Error
                ? err.message
                : translate('projectViews.picker.viewFailed', 'Failed to fetch project view')
          }
        }
      } finally {
        releaseWorkItemSlot()
      }
      if (
        !ownsInflightRequest(inflightProjectViewRequests, requestKey, requestId) ||
        pendingWriteFor(requestKey)
      ) {
        return { invalidated: true, requestId }
      }
      if (
        envelope.ok &&
        args.queryOverride === '' &&
        envelope.data.selectedView.filter &&
        !envelope.data.viewFilterCleared
      ) {
        envelope = {
          ok: false,
          error: {
            type: 'unknown',
            message: translate(
              'projectViews.error.filterClearUnsupported',
              'Update the Orca server to clear the saved filter, or enter a search query.'
            )
          }
        }
      }
      if (
        !envelope.ok &&
        args.queryOverride === '' &&
        envelope.error.type === 'too_large' &&
        envelope.viewFilter === undefined
      ) {
        // Older servers may have counted a filtered subset. Only the lower bound is reliable.
        envelope = { ...envelope, totalCount: undefined }
      }
      if (envelope.ok) {
        const table = envelope.data
        get().githubTaskCache.observeProject(table, target)
        const key = projectViewCacheKey(
          table.project.ownerType,
          table.project.owner,
          table.project.number,
          table.selectedView.id,
          args.queryOverride,
          sourceScope,
          table.project.host
        )
        set((s) => ({
          projectViewCache: withBoundedCacheEntry(s.projectViewCache, key, {
            requestId,
            queryOverride: args.queryOverride,
            data: table,
            fetchedAt: Date.now()
          })
        }))
      } else if (maybeKnownKey) {
        // Why: only stamp the error when we have a resolved key; without one there's nowhere to write it and the renderer classifies from the envelope.
        set((s) => ({
          projectViewCache: withBoundedCacheEntry(s.projectViewCache, maybeKnownKey, {
            requestId,
            queryOverride: args.queryOverride,
            viewFilter: envelope.viewFilter,
            data: s.projectViewCache[maybeKnownKey]?.data ?? null,
            fetchedAt: Date.now(),
            error: envelope.error,
            totalCount: envelope.totalCount
          })
        }))
      }
      return envelope
    })().finally(() => {
      if (ownsInflightRequest(inflightProjectViewRequests, requestKey, requestId)) {
        inflightProjectViewRequests.delete(requestKey)
      }
    })

    inflightProjectViewRequests.set(requestKey, {
      promise: request,
      requestId,
      force: Boolean(options?.force)
    })
    return request
  }
  return { fetchProjectViewTable, ...actions }
}
