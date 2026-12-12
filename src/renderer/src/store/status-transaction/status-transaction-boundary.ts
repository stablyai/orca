import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { AcceptedAgentStatuses } from '../slices/agent-status/status-ownership/accepted-agent-statuses'
import { createAgentStatusTransactionOwner } from '../slices/agent-status/status-ownership/agent-status-transaction-owner'
import { stageHostStatusDraft } from '../slices/runtime-status/host-status-transaction-draft'
import { stagePairedDeviceIds } from '../slices/runtime-status/paired-device-id-slot'
import { createStatusTransaction, swapOpenStatusTransaction } from './status-transaction'

type StorePartial =
  | AppState
  | Partial<AppState>
  | ((state: AppState) => AppState | Partial<AppState>)

const propertyIsEnumerable = Object.prototype.propertyIsEnumerable
const OVERLAY_TARGET: Record<string | symbol, unknown> = {}

/** Lightweight synchronous staging view: reads patch first then base, writes directly into patch without cloning all 1,400+ store keys. */
function createDraftOverlay(base: AppState, patch: Record<string | symbol, unknown>): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy presents base overlaid with mutable patch writes during synchronous transaction staging.
  return new Proxy(OVERLAY_TARGET, {
    get(_target, prop) {
      if (Object.hasOwn(patch, prop)) {
        return patch[prop]
      }
      return Reflect.get(base, prop, base)
    },
    set(_target, prop, value) {
      patch[prop] = value
      return true
    },
    has(_target, prop) {
      return Object.hasOwn(patch, prop) || prop in base
    },
    ownKeys() {
      const seen = new Set<string | symbol>(Reflect.ownKeys(base))
      for (const key of Reflect.ownKeys(patch)) {
        seen.add(key)
      }
      return Array.from(seen)
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (Object.hasOwn(patch, prop)) {
        return { value: patch[prop], writable: true, enumerable: true, configurable: true }
      }
      const descriptor = Object.getOwnPropertyDescriptor(base, prop)
      return descriptor ? { ...descriptor, configurable: true } : undefined
    },
    defineProperty(_target, prop, descriptor) {
      if ('value' in descriptor) {
        patch[prop] = descriptor.value
        return true
      }
      return false
    },
    deleteProperty(_target, prop) {
      delete patch[prop]
      return true
    }
  }) as unknown as AppState
}

/** Materialize own enumerable string and symbol properties once (exact CopyDataProperties semantics) and return null when every entry already matches `current`. */
function readChangedPartial(
  current: AppState,
  partial: Partial<AppState>
): Record<string | symbol, unknown> | null {
  if (partial === null || typeof partial !== 'object') {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null-prototype target stores every own enumerable string/symbol (including __proto__) as plain data.
  const materialized = Object.assign(Object.create(null), partial) as Record<
    string | symbol,
    unknown
  >
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: current is the non-null AppState record.
  const currentRecord = current as Record<string | symbol, unknown>
  const keys = Reflect.ownKeys(materialized)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]
    if (
      !propertyIsEnumerable.call(currentRecord, key) ||
      !Object.is(currentRecord[key], materialized[key])
    ) {
      return materialized
    }
  }
  return null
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
        let mergePatch: Record<string | symbol, unknown> | null = null
        let agentDraft: AcceptedAgentStatuses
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
          let stagedView: AppState
          let replacePatch: Record<string | symbol, unknown> | null = null
          if (replace === true) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Zustand's replace overload requires a complete state.
            replaceNext = requested as AppState
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null-prototype overlay captures staging writes without mutating read-only snapshots.
            replacePatch = Object.create(null) as Record<string | symbol, unknown>
            stagedView = createDraftOverlay(replaceNext, replacePatch)
          } else {
            const base = get()
            const changed = readChangedPartial(base, requested)
            if (changed === null && transaction.hostStatuses === undefined) {
              return
            }
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null-prototype patch map holds only changed and staged keys.
            mergePatch = changed ?? (Object.create(null) as Record<string | symbol, unknown>)
            stagedView = createDraftOverlay(base, mergePatch)
          }
          // Host statuses stage first: agent projection preparation reads the composed root write.
          stageHostStatusDraft(transaction, current, stagedView)
          stagePairedDeviceIds(current, stagedView, transaction.hostStatuses)
          agentDraft = agentStatuses.stage(current, stagedView)
          if (replaceNext !== null && replacePatch !== null) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replaceNext is a non-null AppState record.
            const replaceRecord = replaceNext as Record<string | symbol, unknown>
            const patchKeys = Reflect.ownKeys(replacePatch)
            let mutated = false
            for (let i = 0; i < patchKeys.length; i += 1) {
              const key = patchKeys[i]
              if (
                !propertyIsEnumerable.call(replaceRecord, key) ||
                !Object.is(replaceRecord[key], replacePatch[key])
              ) {
                mutated = true
                break
              }
            }
            if (mutated) {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: merging replacePatch onto replaceNext yields a complete AppState.
              replaceNext = { ...replaceNext, ...replacePatch } as AppState
            }
          }
        } finally {
          transaction.hostStatuses = outerHostStatuses
        }
        agentStatuses.commit()
        if (replaceNext !== null) {
          write(replaceNext, true)
        } else if (mergePatch !== null) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mergePatch contains only own enumerable changed/staged keys of AppState.
          write(mergePatch as Partial<AppState>, false)
        }
        // Host status listeners wake from the root write itself.
        agentStatuses.notify(agentDraft)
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
