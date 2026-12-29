import { errorMessage } from '#shared/errors/error-message'
import type { StateCreator } from 'zustand'
import { createRuntimeItsaplanClient } from '@/runtime/itsaplan/runtime-itsaplan-client'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import {
  itsaplanRequestFailure,
  type ItsaplanConnectionStatus,
  type ItsaplanIssueDetail
} from '#shared/itsaplan/itsaplan-types'
import type { AppState } from '../../types'
import { itsaplanIssueListCacheKey, type ItsaplanSlice } from './itsaplan-slice-contract'
import {
  DISCONNECTED_STATUS,
  dedupe,
  isItsaplanNotConnectedError,
  markIssueListsStale,
  notConnectedFailure,
  resetInflightReads
} from './itsaplan-slice-cache'

export const createItsaplanSlice: StateCreator<AppState, [], [], ItsaplanSlice> = (set, get) => {
  const client = () => createRuntimeItsaplanClient(defaultScopeSource(get().settings))
  const runtimeContextKey = () => getProviderRuntimeContextKey(get().settings)
  // A status read from another runtime cannot vouch for this one, even when both name the same instance.
  const connectedInstanceId = (): string | undefined =>
    get().itsaplanStatusContextKey === runtimeContextKey()
      ? get().itsaplanStatus?.instance?.id
      : undefined
  // The host refused the instance shown here, so the status reread drops what belongs to it.
  const rereadReplacedConnection = (): void => {
    void get()
      .refreshItsaplanStatus()
      .catch(() => {})
  }
  // The instance the cached issues belong to; it outlives a failed status read.
  let cachedInstanceId: string | null = null
  // Bumped on disconnect/reconnect so reads and writes started for the old account never land.
  let generation = 0
  const setIfCurrent = (
    gen: number,
    update: Partial<ItsaplanSlice> | ((state: AppState) => Partial<ItsaplanSlice>)
  ): void => {
    if (gen === generation) {
      set(update)
    }
  }
  // Why: a read that started before a create or update must not mark its stale result fresh.
  let listsVersion = 0
  const detailVersions = new Map<number, number>()
  const detailReadsInFlight = new Map<number, number>()
  const invalidateDetail = (issueId: number): void => {
    detailVersions.set(issueId, (detailVersions.get(issueId) ?? 0) + 1)
  }
  const resetConnectionScope = (): void => {
    generation += 1
    resetInflightReads()
    set({
      itsaplanProjects: null,
      itsaplanProjectMetadata: {},
      itsaplanIssueLists: {},
      itsaplanIssueDetails: {}
    })
  }

  return {
    itsaplanStatus: null,
    itsaplanStatusContextKey: null,
    itsaplanConnectionRevision: 0,
    itsaplanProjects: null,
    itsaplanProjectMetadata: {},
    itsaplanIssueLists: {},
    itsaplanIssueDetails: {},

    refreshItsaplanStatus: () => {
      const contextKey = runtimeContextKey()
      const previousKey = get().itsaplanStatusContextKey
      if (previousKey !== null && previousKey !== contextKey) {
        // Another runtime owns a different account, so drop everything read under the old one.
        resetConnectionScope()
        set({ itsaplanStatus: null, itsaplanStatusContextKey: null })
      }
      return dedupe(`status:${contextKey}`, async () => {
        const gen = generation
        let status: ItsaplanConnectionStatus
        try {
          status = await client().status()
        } catch {
          // Settle out of the null "checking" state so setup UI does not spin forever.
          status = DISCONNECTED_STATUS
        }
        if (runtimeContextKey() === contextKey && gen === generation) {
          const instanceId = status.instance?.id ?? null
          if (instanceId && cachedInstanceId && instanceId !== cachedInstanceId) {
            // Another client reconnected this host, so the cached issues belong to the old instance.
            resetConnectionScope()
            set((state) => ({ itsaplanConnectionRevision: state.itsaplanConnectionRevision + 1 }))
          }
          cachedInstanceId = instanceId ?? cachedInstanceId
          set({ itsaplanStatus: status, itsaplanStatusContextKey: contextKey })
        }
        return status
      })
    },

    connectItsaplan: async (args) => {
      const result = await client().connect(args)
      if (result.ok) {
        resetConnectionScope()
        await get().refreshItsaplanStatus()
        set((state) => ({ itsaplanConnectionRevision: state.itsaplanConnectionRevision + 1 }))
      }
      return result
    },

    detectItsaplanApiUrl: (appUrl) => client().detectApiUrl({ appUrl }),

    disconnectItsaplan: async () => {
      // Reset before and after so reads racing the credential removal are dropped too.
      const contextKey = runtimeContextKey()
      resetConnectionScope()
      await client().disconnect()
      if (runtimeContextKey() !== contextKey) {
        // Another runtime is focused now; its own status refresh owns the caches.
        return
      }
      resetConnectionScope()
      set({
        itsaplanStatus: DISCONNECTED_STATUS,
        itsaplanStatusContextKey: runtimeContextKey()
      })
    },

    loadItsaplanProjects: async (opts) => {
      const cached = get().itsaplanProjects
      if (cached && !opts?.force) {
        return cached
      }
      return dedupe('projects', async () => {
        const gen = generation
        const projects = await client().listProjects()
        setIfCurrent(gen, { itsaplanProjects: projects })
        return projects
      })
    },

    loadItsaplanProjectMetadata: async (projectRef, opts) => {
      const cached = get().itsaplanProjectMetadata[projectRef]
      if (cached && !opts?.force) {
        return cached
      }
      return dedupe(`metadata:${projectRef}`, async () => {
        const gen = generation
        const metadata = await client().getProjectMetadata({ projectRef })
        setIfCurrent(gen, (state) => ({
          itsaplanProjectMetadata: { ...state.itsaplanProjectMetadata, [projectRef]: metadata }
        }))
        return metadata
      })
    },

    loadItsaplanIssues: async (query, opts) => {
      const key = itsaplanIssueListCacheKey(query)
      const cached = get().itsaplanIssueLists[key]
      // fetchedAt 0 marks an entry invalidated by a create, so it refetches.
      if (cached && cached.fetchedAt > 0 && !cached.error && !opts?.force) {
        return cached.issues
      }
      return dedupe(`issues:${key}`, async () => {
        const gen = generation
        const version = listsVersion
        const previous = get().itsaplanIssueLists[key]
        setIfCurrent(gen, (state) => ({
          itsaplanIssueLists: {
            ...state.itsaplanIssueLists,
            [key]: {
              issues: previous?.issues ?? [],
              fetchedAt: previous?.fetchedAt ?? 0,
              error: null,
              loading: true
            }
          }
        }))
        try {
          const issues = await client().listIssues(query)
          setIfCurrent(gen, (state) => ({
            itsaplanIssueLists: {
              ...state.itsaplanIssueLists,
              [key]: {
                issues,
                fetchedAt: version === listsVersion ? Date.now() : 0,
                error: null,
                loading: false
              }
            }
          }))
          return issues
        } catch (error) {
          const entry = get().itsaplanIssueLists[key]
          const message = errorMessage(error)
          setIfCurrent(gen, (state) => ({
            itsaplanIssueLists: {
              ...state.itsaplanIssueLists,
              [key]: {
                issues: entry?.issues ?? [],
                fetchedAt: entry?.fetchedAt ?? 0,
                error: message,
                loading: false
              }
            }
          }))
          return entry?.issues ?? []
        }
      })
    },

    loadItsaplanIssueDetail: async (issueId, opts) => {
      const cached = get().itsaplanIssueDetails[issueId]
      if (cached && !opts?.force) {
        return cached
      }
      const version = detailVersions.get(issueId) ?? 0
      return dedupe(`detail:${issueId}:${version}`, async () => {
        const gen = generation
        detailReadsInFlight.set(issueId, (detailReadsInFlight.get(issueId) ?? 0) + 1)
        try {
          const detail = await client().getIssue({
            issueId,
            projectRef: opts?.projectRef,
            expectedInstanceId: connectedInstanceId()
          })
          if (detail && version === (detailVersions.get(issueId) ?? 0)) {
            setIfCurrent(gen, (state) => ({
              itsaplanIssueDetails: { ...state.itsaplanIssueDetails, [issueId]: detail }
            }))
          }
          return detail
        } catch (error) {
          if (gen === generation && isItsaplanNotConnectedError(errorMessage(error))) {
            rereadReplacedConnection()
          }
          throw error
        } finally {
          const left = (detailReadsInFlight.get(issueId) ?? 1) - 1
          if (left > 0) {
            detailReadsInFlight.set(issueId, left)
          } else {
            detailReadsInFlight.delete(issueId)
          }
        }
      })
    },

    createItsaplanIssue: async (args) => {
      const expectedInstanceId = connectedInstanceId()
      if (!expectedInstanceId) {
        return notConnectedFailure()
      }
      const gen = generation
      const result = await client().createIssue({
        ...args,
        expectedInstanceId
      })
      if (result.ok) {
        listsVersion += 1
        setIfCurrent(gen, (state) => ({
          itsaplanIssueLists: markIssueListsStale(state.itsaplanIssueLists)
        }))
      } else if (gen === generation && result.error === 'notConnected') {
        rereadReplacedConnection()
      }
      return result
    },

    updateItsaplanIssue: async (issueId, updates, projectRef) => {
      const expectedInstanceId = connectedInstanceId()
      if (!expectedInstanceId) {
        return notConnectedFailure()
      }
      const gen = generation
      const result = await client()
        .updateIssue({ issueId, projectRef, expectedInstanceId, updates })
        // A lost reply may hide a saved change, so it recovers like any failed update.
        .catch((error: unknown) => itsaplanRequestFailure(errorMessage(error)))
      if (gen !== generation) {
        return result
      }
      if (!result.ok && result.error === 'notConnected') {
        // Nothing was sent, and a detail read now could load another tracker's issue.
        rereadReplacedConnection()
        return result
      }
      const detailCached = Boolean(get().itsaplanIssueDetails[issueId])
      // Invalidation drops a first read still in flight, so that read is replaced below.
      const detailWanted = detailCached || detailReadsInFlight.has(issueId)
      listsVersion += 1
      invalidateDetail(issueId)
      if (detailWanted && (!result.ok || !detailCached)) {
        // A failed PATCH may still have committed, so the server copy is read again.
        void get()
          .loadItsaplanIssueDetail(issueId, { force: true, projectRef })
          .catch(() => {})
      }
      if (!result.ok) {
        set((state) => ({ itsaplanIssueLists: markIssueListsStale(state.itsaplanIssueLists) }))
      }
      if (result.ok) {
        const updated = result.issue
        setIfCurrent(gen, (state) => {
          const detail = state.itsaplanIssueDetails[issueId]
          const nextDetail: ItsaplanIssueDetail | undefined = detail && { ...detail, ...updated }
          return {
            itsaplanIssueDetails: nextDetail
              ? { ...state.itsaplanIssueDetails, [issueId]: nextDetail }
              : state.itsaplanIssueDetails,
            // A state or assignee change can move the issue between filtered lists.
            itsaplanIssueLists: markIssueListsStale(state.itsaplanIssueLists, updated)
          }
        })
      }
      return result
    },

    addItsaplanComment: async (issueId, body) => {
      const expectedInstanceId = connectedInstanceId()
      if (!expectedInstanceId) {
        return notConnectedFailure()
      }
      const gen = generation
      const result = await client().addComment({
        issueId,
        expectedInstanceId,
        body
      })
      if (result.ok && gen === generation) {
        // A read already in flight predates the comment and would remove it again.
        invalidateDetail(issueId)
        setIfCurrent(gen, (state) => {
          const detail = state.itsaplanIssueDetails[issueId]
          return detail
            ? {
                itsaplanIssueDetails: {
                  ...state.itsaplanIssueDetails,
                  [issueId]: { ...detail, comments: [...detail.comments, result.comment] }
                }
              }
            : {}
        })
      } else if (!result.ok && gen === generation && result.error === 'notConnected') {
        rereadReplacedConnection()
      }
      return result
    }
  }
}
