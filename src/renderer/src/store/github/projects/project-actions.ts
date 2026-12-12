import { translate } from '@/i18n/i18n'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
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
import { backgroundProjectSnapshotDeferred } from './project-view-field-writes'
import { noteProjectViewProviderRead } from './project-view-show-refetch'

export const createProjectActions = (
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<
  GitHubSlice,
  'fetchProjectViewTable' | 'updateProjectFieldValue' | 'clearProjectFieldValue'
> => {
  const fields = createProjectFieldActions(set, get)
  return {
    fetchProjectViewTable: async (target, args, options) => {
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
      if (!options?.force && maybeKnownKey) {
        const cached = get().projectViewCache[maybeKnownKey]
        if (cached?.data && Date.now() - cached.fetchedAt < WORK_ITEMS_CACHE_TTL) {
          return { ok: true, data: cached.data }
        }
      }

      let waitedForUpgrade = false
      for (;;) {
        const existing = inflightProjectViewRequests.get(requestKey)
        if (!existing) {
          break
        }
        // Forced callers must await weaker in-flight work then refetch, like fetchWorkItems.
        if (!options?.force || existing.force) {
          // Joining keeps that flight's apply policy. A foreground caller must not discard with it.
          if (existing.background && options?.background !== true) {
            existing.background = false
          }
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
      const watchedKey = maybeKnownKey
      const generationAtStart = watchedKey ? fields.fieldWrites.generation(watchedKey) : 0
      const pendingAtStart = watchedKey ? fields.fieldWrites.hasPending(watchedKey) : false
      let slotHeld = false
      const releaseSlot = (): void => {
        if (!slotHeld) {
          return
        }
        slotHeld = false
        releaseWorkItemSlot()
      }
      const request = (async (): Promise<GetProjectViewTableResult> => {
        await acquireWorkItemSlot()
        slotHeld = true
        try {
          // The in-flight map already covers the wait for a slot. Cooldown starts when the provider call does.
          noteProjectViewProviderRead(requestKey)
          const envelope =
            target.kind === 'environment'
              ? await callRuntimeRpc<GetProjectViewTableResult>(
                  target,
                  'github.project.viewTable',
                  args,
                  { timeoutMs: 60_000 }
                )
              : await window.api.gh.getProjectViewTable(args)
          // Bounded waits may overlap stronger requests; late non-OK results must not overwrite their newer data/errors.
          if (!ownsInflightRequest(inflightProjectViewRequests, requestKey, requestId)) {
            return envelope
          }
          if (envelope.ok) {
            const table = envelope.data
            const key = projectViewCacheKey(
              table.project.ownerType,
              table.project.owner,
              table.project.number,
              table.selectedView.id,
              args.queryOverride,
              sourceScope,
              table.project.host
            )
            if (
              key === watchedKey &&
              backgroundProjectSnapshotDeferred({
                background: inflightProjectViewRequests.get(requestKey)?.background === true,
                generationAtStart,
                generationNow: fields.fieldWrites.generation(key),
                pending: fields.fieldWrites.hasPending(key),
                pendingAtStart
              })
            ) {
              // Drop this flight before the replacement read so that read cannot join the snapshot we refused.
              releaseSlot()
              inflightProjectViewRequests.delete(requestKey)
              await fields.fieldWrites.whenSettled(key).catch(() => undefined)
              return await get().fetchProjectViewTable(target, args, options)
            }
            // Board rows are partial and unversioned: they can only ask task records to verify.
            get().githubTaskCache.observeProject(table, target)
            set((s) => ({
              projectViewCache: withBoundedCacheEntry(s.projectViewCache, key, {
                data: table,
                fetchedAt: Date.now()
              })
            }))
          } else if (maybeKnownKey) {
            // Why: only stamp the error when we have a resolved key; without one there's nowhere to write it and the renderer classifies from the envelope.
            set((s) => ({
              projectViewCache: withBoundedCacheEntry(s.projectViewCache, maybeKnownKey, {
                data: s.projectViewCache[maybeKnownKey]?.data ?? null,
                fetchedAt: Date.now(),
                error: envelope.error
              })
            }))
          }
          return envelope
        } catch (err) {
          // Classify unexpected IPC failures into the same envelope so renderer handles one error shape.
          console.error('Failed to fetch GitHub project view:', err)
          return {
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
          releaseSlot()
        }
      })().finally(() => {
        if (ownsInflightRequest(inflightProjectViewRequests, requestKey, requestId)) {
          inflightProjectViewRequests.delete(requestKey)
        }
      })

      inflightProjectViewRequests.set(requestKey, {
        promise: request,
        requestId,
        force: Boolean(options?.force),
        background: options?.background === true
      })
      return request
    },
    updateProjectFieldValue: fields.updateProjectFieldValue,
    clearProjectFieldValue: fields.clearProjectFieldValue
  }
}
