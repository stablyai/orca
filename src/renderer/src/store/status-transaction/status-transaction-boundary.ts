import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import {
  createAgentStatusTransactionOwner,
  type StagedAgentStatusDraft
} from '../slices/agent-status/status-ownership/agent-status-transaction-owner'
import { stageHostStatusDraft } from '../slices/runtime-status/host-status-transaction-draft'
import { stagePairedDeviceIds } from '../slices/runtime-status/paired-device-id-slot'
import { createStatusTransaction, swapOpenStatusTransaction } from './status-transaction'
import { CHUNKED_FORCE_PUBLISH, type ChunkedStoreApi } from '../create-chunked-store'
import { materializeOwnEnumerable, type SnapshotKey } from '../chunked-snapshot'

type StorePartial =
  | AppState
  | Partial<AppState>
  | ((state: AppState) => AppState | Partial<AppState>)

const propertyIsEnumerable = Object.prototype.propertyIsEnumerable
const AGENT_PROJECTION_EXTRA_KEYS: readonly SnapshotKey[] = ['agentStatusByPaneKey']
const OVERLAY_TARGET: Record<SnapshotKey, unknown> = Object.create(null)

/** Lightweight synchronous overlay for staging: reads patch then base, writes into patch without cloning all 1,400+ keys. */
function createDraftOverlay(base: AppState, patch: Record<SnapshotKey, unknown>): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy presents base overlaid with mutable patch writes during synchronous transaction staging.
  return new Proxy(OVERLAY_TARGET, {
    get(_target, prop) {
      if (Object.hasOwn(patch, prop)) {
        return patch[prop]
      }
      return Reflect.get(base, prop)
    },
    set(_target, prop, value) {
      patch[prop] = value
      return true
    },
    has(_target, prop) {
      return Object.hasOwn(patch, prop) || prop in base
    },
    ownKeys() {
      const baseKeys = Reflect.ownKeys(base)
      const patchKeys = Reflect.ownKeys(patch)
      if (patchKeys.length === 0) {
        return baseKeys
      }
      const seen = new Set<SnapshotKey>(baseKeys)
      const merged: SnapshotKey[] = [...baseKeys]
      for (let i = 0; i < patchKeys.length; i += 1) {
        const key = patchKeys[i]
        if (!seen.has(key)) {
          seen.add(key)
          merged.push(key)
        }
      }
      return merged
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (Object.hasOwn(patch, prop)) {
        return { value: patch[prop], writable: true, enumerable: true, configurable: true }
      }
      const desc = Reflect.getOwnPropertyDescriptor(base, prop)
      return desc ? { ...desc, writable: true, configurable: true } : undefined
    }
  }) as unknown as AppState
}

function hasChangedEntry(current: AppState, candidate: Record<SnapshotKey, unknown>): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: current is the non-null AppState record.
  const currentRecord = current as Record<SnapshotKey, unknown>
  const keys = Reflect.ownKeys(candidate)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]
    if (
      !propertyIsEnumerable.call(currentRecord, key) ||
      !Object.is(currentRecord[key], candidate[key])
    ) {
      return true
    }
  }
  return false
}

function clonePatch(source: Record<SnapshotKey, unknown> | null): Record<SnapshotKey, unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null-prototype record stores arbitrary own enumerable string/symbol keys safely.
  const target = Object.create(null) as Record<SnapshotKey, unknown>
  if (source !== null) {
    Object.assign(target, source)
  }
  return target
}

function toMaterializedReplace(requested: AppState | Partial<AppState>): AppState {
  if (requested === null || typeof requested !== 'object') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preserves Zustand replace semantics for non-object values.
    return requested as AppState
  }
  // Evaluate any own enumerable getters BEFORE staging/committing live status owners so a throwing getter never mutates live rows.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replace=true requires a complete AppState record.
  return materializeOwnEnumerable(requested) as unknown as AppState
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: app store is created with createChunkedStore, adding subscribeKeys and CHUNKED_FORCE_PUBLISH.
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
        let mergePatch: Record<SnapshotKey, unknown> | null = null
        let mergeBase: AppState = current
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
            const replaceBase = get()
            const replacePatch = clonePatch(null)
            const stagedView = createDraftOverlay(rawReplace, replacePatch)
            const incrementalStatuses =
              replaceBase.runtimeStatusByEnvironmentId === current.runtimeStatusByEnvironmentId
                ? transaction.hostStatuses
                : undefined
            stageHostStatusDraft(transaction, current, stagedView)
            stagePairedDeviceIds(replaceBase, stagedView, incrementalStatuses)
            agentDraft = agentStatuses.stage(replaceBase, stagedView)
            replaceNext = hasChangedEntry(rawReplace, replacePatch)
              ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: merging replacePatch onto rawReplace yields a complete AppState.
                ({ ...rawReplace, ...replacePatch } as AppState)
              : rawReplace
          } else {
            // Materialize partial getters BEFORE reading base so re-entrant writes inside getters settle first.
            const materialized =
              requested !== null && typeof requested === 'object'
                ? materializeOwnEnumerable(requested)
                : null
            const base = get()
            const changed =
              materialized !== null && hasChangedEntry(base, materialized) ? materialized : null
            if (changed === null && transaction.hostStatuses === undefined) {
              return
            }
            const patch = clonePatch(changed)
            const stagedView = createDraftOverlay(base, patch)
            const incrementalStatuses =
              base.runtimeStatusByEnvironmentId === current.runtimeStatusByEnvironmentId
                ? transaction.hostStatuses
                : undefined
            // Host statuses stage first: agent projection preparation reads the composed root write.
            stageHostStatusDraft(transaction, current, stagedView)
            stagePairedDeviceIds(base, stagedView, incrementalStatuses)
            agentDraft = agentStatuses.stage(base, stagedView)
            mergeBase = base
            mergePatch = patch
          }
        } finally {
          transaction.hostStatuses = outerHostStatuses
        }
        agentDraft.commit()
        const commitRootWrite = (): void => {
          if (replaceNext !== null) {
            write(replaceNext, true)
          } else if (mergePatch !== null) {
            if (get() === mergeBase) {
              // Fast O(changed keys) path: avoids cloning all 1,400+ keys on every merge write.
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mergePatch contains only own enumerable changed/staged keys of AppState.
              write(mergePatch as Partial<AppState>, false)
            } else {
              // Re-entrant write mutated root during staging/commit: match exact replace semantics against mergeBase.
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: merging mergePatch onto mergeBase produces a complete AppState.
              write({ ...mergeBase, ...mergePatch } as AppState, true)
            }
          }
        }
        const forcePublish = chunkedApi[CHUNKED_FORCE_PUBLISH]
        if (agentDraft.projectionChanged && forcePublish) {
          forcePublish(AGENT_PROJECTION_EXTRA_KEYS, commitRootWrite)
        } else {
          commitRootWrite()
        }
        // Host status listeners wake from the root write itself.
        agentStatuses.notify(agentDraft.statuses)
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
