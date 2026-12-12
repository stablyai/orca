import type { StateCreator } from 'zustand'
import { isManagedChunkedSnapshot, materializeOwnEnumerable } from '../chunked-snapshot'
import { CHUNKED_FORCE_PUBLISH, type ChunkedStoreApi } from '../create-chunked-store'
import type { AppState } from '../types'
import {
  createAgentStatusTransactionOwner,
  type StagedAgentStatusDraft
} from '../slices/agent-status/status-ownership/agent-status-transaction-owner'
import { stageHostStatusDraft } from '../slices/runtime-status/host-status-transaction-draft'
import { stagePairedDeviceIds } from '../slices/runtime-status/paired-device-id-slot'
import { createStatusTransaction, swapOpenStatusTransaction } from './status-transaction'

type StorePartial =
  | AppState
  | Partial<AppState>
  | ((state: AppState) => AppState | Partial<AppState>)

const propertyIsEnumerable = Object.prototype.propertyIsEnumerable
const OVERLAY_TARGET: Record<string | symbol, unknown> = {}
const AGENT_PROJECTION_EXTRA_KEYS = ['agentStatusByPaneKey'] as const
const MAX_STAGING_RETRIES = 8

/** Lightweight synchronous staging view: reads patch first then base, writes directly into patch without cloning all 1,400+ store keys. */
function createDraftOverlay(base: AppState, patch: Record<string | symbol, unknown>): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy presents base overlaid with mutable patch writes during synchronous transaction staging.
  return new Proxy(OVERLAY_TARGET, {
    get: (_target, prop) =>
      Object.hasOwn(patch, prop) ? patch[prop] : Reflect.get(base, prop, base),
    set: (_target, prop, value) => ((patch[prop] = value), true),
    has: (_target, prop) => Object.hasOwn(patch, prop) || prop in base,
    ownKeys: () =>
      Array.from(new Set<string | symbol>([...Reflect.ownKeys(base), ...Reflect.ownKeys(patch)])),
    getOwnPropertyDescriptor(_target, prop) {
      if (Object.hasOwn(patch, prop)) {
        return { value: patch[prop], writable: true, enumerable: true, configurable: true }
      }
      const descriptor = Object.getOwnPropertyDescriptor(base, prop)
      return descriptor ? { ...descriptor, configurable: true } : undefined
    },
    defineProperty: (_target, prop, descriptor) =>
      'value' in descriptor ? ((patch[prop] = descriptor.value), true) : false,
    deleteProperty: (_target, prop) => (delete patch[prop], true)
  }) as unknown as AppState
}

/** Return true if any key in the already-materialized patch differs from `current`. */
function hasChangedEntry(
  current: AppState,
  materialized: Record<string | symbol, unknown>
): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: current is the non-null AppState record.
  const currentRecord = current as Record<string | symbol, unknown>
  const keys = Reflect.ownKeys(materialized)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]
    if (
      !propertyIsEnumerable.call(currentRecord, key) ||
      !Object.is(currentRecord[key], materialized[key])
    ) {
      return true
    }
  }
  return false
}

function toMaterializedReplace(requested: AppState | Partial<AppState>): AppState {
  if (isManagedChunkedSnapshot(requested)) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: managed snapshot is already a data-only AppState without getters.
    return requested as AppState
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace=true requires a complete object state.
  const materialized = materializeOwnEnumerable(requested as object)
  Object.setPrototypeOf(materialized, Object.prototype)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: materialized holds every own enumerable property of the replacement AppState.
  return materialized as unknown as AppState
}

/** Copy a null-prototype data map so retry attempts never retain mutations from a superseded staging pass. */
function clonePatch(
  source: Record<string | symbol, unknown> | null
): Record<string | symbol, unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null-prototype data map holds only own enumerable string/symbol keys.
  const copy = Object.create(null) as Record<string | symbol, unknown>
  if (source !== null) {
    Object.assign(copy, source)
  }
  return copy
}

/**
 * Outermost policy: finish transformations and getters, then per write stage each status owner's
 * draft, commit the drafts before the root write, and notify owners after it.
 */
export function withStatusTransaction(
  createState: StateCreator<AppState, [], []>
): StateCreator<AppState, [], []> {
  return (set, get, api) => {
    const subscribe = api.subscribe
    api.subscribe = (listener) =>
      subscribe((state, prevState) => {
        try {
          listener(state, prevState)
        } catch (error) {
          console.error('Store observer failed', error)
        }
      })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: optional internal symbol hook present when backed by createChunkedStore.
    const chunkedApi = api as ChunkedStoreApi<AppState>
    if (typeof chunkedApi.subscribeKeys === 'function') {
      const subscribeKeys = chunkedApi.subscribeKeys
      chunkedApi.subscribeKeys = (keys, listener) =>
        subscribeKeys(keys, (state, prevState) => {
          try {
            listener(state, prevState)
          } catch (error) {
            console.error('Store keyed observer failed', error)
          }
        })
    }
    const transaction = createStatusTransaction()
    const agentStatuses = createAgentStatusTransactionOwner()
    let commitDepth = 0
    let completedWrites = 0
    const wrap = (write: typeof set): typeof set => {
      const wrapped = (partial: StorePartial, replace?: boolean): void => {
        const current = get()
        // An updater may write this store re-entrantly; each write keeps its own staged drafts.
        const outerOpen = swapOpenStatusTransaction(transaction)
        const outerBase = transaction.base
        const outerHostStatuses = transaction.hostStatuses
        transaction.base = current
        transaction.hostStatuses = undefined
        let replaceNext: AppState | null = null
        let mergePatch: Record<string | symbol, unknown> | null = null
        let committedBase: AppState = current
        let agentDraft!: StagedAgentStatusDraft
        try {
          let requested: AppState | Partial<AppState>
          try {
            requested = typeof partial === 'function' ? partial(current) : partial
          } finally {
            transaction.base = outerBase
            swapOpenStatusTransaction(outerOpen)
          }
          if (requested === current && transaction.hostStatuses === undefined) {
            return
          }
          if (replace === true) {
            const rawReplace = toMaterializedReplace(requested)
            for (let attempt = 0; ; attempt += 1) {
              const stagingBase = get()
              const replacePatch = clonePatch(null)
              const stagedView = createDraftOverlay(rawReplace, replacePatch)
              const incrementalStatuses =
                stagingBase.runtimeStatusByEnvironmentId === current.runtimeStatusByEnvironmentId
                  ? transaction.hostStatuses
                  : undefined
              stageHostStatusDraft(transaction, current, stagedView)
              stagePairedDeviceIds(stagingBase, stagedView, incrementalStatuses)
              agentDraft = agentStatuses.stage(stagingBase, stagedView)
              if (get() === stagingBase) {
                committedBase = stagingBase
                replaceNext = hasChangedEntry(rawReplace, replacePatch)
                  ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: merging replacePatch onto rawReplace yields a complete AppState.
                    ({ ...rawReplace, ...replacePatch } as AppState)
                  : rawReplace
                break
              }
              if (attempt >= MAX_STAGING_RETRIES) {
                throw new Error('Status transaction staging exceeded maximum re-entrant retries')
              }
            }
          } else {
            // Materialize partial getters BEFORE reading stagingBase so re-entrant writes inside getters settle first.
            const materialized =
              requested !== null && typeof requested === 'object'
                ? materializeOwnEnumerable(requested)
                : null
            for (let attempt = 0; ; attempt += 1) {
              const stagingBase = get()
              const changed =
                materialized !== null && hasChangedEntry(stagingBase, materialized)
                  ? materialized
                  : null
              if (changed === null && transaction.hostStatuses === undefined) {
                return
              }
              const patch = clonePatch(changed)
              const stagedView = createDraftOverlay(stagingBase, patch)
              const incrementalStatuses =
                stagingBase.runtimeStatusByEnvironmentId === current.runtimeStatusByEnvironmentId
                  ? transaction.hostStatuses
                  : undefined
              // Host statuses stage first: agent projection preparation reads the composed root write.
              stageHostStatusDraft(transaction, current, stagedView)
              stagePairedDeviceIds(stagingBase, stagedView, incrementalStatuses)
              agentDraft = agentStatuses.stage(stagingBase, stagedView)
              if (get() === stagingBase) {
                committedBase = stagingBase
                mergePatch = patch
                break
              }
              if (attempt >= MAX_STAGING_RETRIES) {
                throw new Error('Status transaction staging exceeded maximum re-entrant retries')
              }
            }
          }
        } finally {
          transaction.hostStatuses = outerHostStatuses
        }
        const writesBeforeCommit = completedWrites
        let finalized = false
        commitDepth += 1
        try {
          agentDraft.commitProjection()
          let postCommitBase = get()
          if (postCommitBase === committedBase) {
            agentDraft.commitFinalize()
            finalized = true
          } else {
            // Re-entry interrupted projection publication before status rows committed; reconcile and commit atomically once settled.
            for (let reconcile = 0; ; reconcile += 1) {
              if (reconcile >= MAX_STAGING_RETRIES) {
                throw new Error(
                  'Status transaction reconciliation exceeded maximum re-entrant retries'
                )
              }
              committedBase = postCommitBase
              const reconcilePatch = clonePatch(replaceNext !== null ? null : mergePatch)
              const reconcileView = createDraftOverlay(
                replaceNext ?? postCommitBase,
                reconcilePatch
              )
              stagePairedDeviceIds(postCommitBase, reconcileView, undefined)
              const reconciledAgent = agentStatuses.reconcile(postCommitBase, reconcileView)
              if (get() === postCommitBase) {
                reconciledAgent.commitProjection()
                reconciledAgent.commitFinalize()
                agentDraft = reconciledAgent
                if (replaceNext !== null && hasChangedEntry(replaceNext, reconcilePatch)) {
                  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: merging reconciled fields onto replaceNext yields a complete AppState.
                  replaceNext = { ...replaceNext, ...reconcilePatch } as AppState
                } else if (replaceNext === null) {
                  mergePatch = reconcilePatch
                }
                finalized = true
                break
              }
              postCommitBase = get()
            }
          }
        } catch (error) {
          if (!finalized) {
            try {
              const latest = get()
              agentStatuses.reconcile(latest, latest).commitProjection()
            } catch {
              // Preserve the original commit/reconciliation error.
            }
          }
          throw error
        } finally {
          commitDepth -= 1
          if (commitDepth === 0 && !finalized && completedWrites > writesBeforeCommit) {
            try {
              agentStatuses.notify(get().agentStatusByPaneKey)
            } catch {
              // Preserve the original commit/reconciliation error.
            }
          }
        }
        const commitRootWrite = (): void => {
          if (replaceNext !== null) {
            write(replaceNext, true)
          } else if (mergePatch !== null) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mergePatch contains only own enumerable changed/staged keys of AppState.
            write(mergePatch as Partial<AppState>, false)
          }
        }
        const forcePublish = chunkedApi[CHUNKED_FORCE_PUBLISH]
        if (agentDraft.projectionChanged && forcePublish) {
          forcePublish(AGENT_PROJECTION_EXTRA_KEYS, commitRootWrite)
        } else {
          commitRootWrite()
        }
        completedWrites += 1
        if (commitDepth === 0) {
          agentStatuses.notify(agentDraft.statuses)
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: named parameters implement both Zustand setState overloads without rest-args allocation.
      return wrapped as typeof set
    }
    api.setState = wrap(api.setState)
    const state = createState(wrap(set), get, api)
    const initial = agentStatuses.initialize(state)
    api.getInitialState = () => initial
    return state
  }
}
