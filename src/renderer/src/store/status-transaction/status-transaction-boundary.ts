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

/** Read each own enumerable string and symbol key of a partial write once, returning null when every entry already matches `current` by `Object.is`. */
function readChangedPartial(
  current: AppState,
  partial: Partial<AppState>
): Partial<AppState> | null {
  if (partial === null || typeof partial !== 'object') {
    return partial
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both current and partial are non-null objects checked above.
  const currentRecord = current as Record<string | symbol, unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both current and partial are non-null objects checked above.
  const partialRecord = partial as Record<string | symbol, unknown>
  let materialized: Record<string | symbol, unknown> | null = null
  for (const key in partialRecord) {
    if (!propertyIsEnumerable.call(partialRecord, key)) {
      continue
    }
    const value = partialRecord[key]
    if (materialized !== null) {
      materialized[key] = value
    } else if (
      !propertyIsEnumerable.call(currentRecord, key) ||
      !Object.is(currentRecord[key], value)
    ) {
      materialized = { [key]: value }
    }
  }
  const symbols = Object.getOwnPropertySymbols(partialRecord)
  for (let i = 0; i < symbols.length; i += 1) {
    const sym = symbols[i]
    if (!propertyIsEnumerable.call(partialRecord, sym)) {
      continue
    }
    const value = partialRecord[sym]
    if (materialized !== null) {
      materialized[sym] = value
    } else if (
      !propertyIsEnumerable.call(currentRecord, sym) ||
      !Object.is(currentRecord[sym], value)
    ) {
      materialized = { [sym]: value }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: materialized contains a subset of keys and values read from partial.
  return materialized as Partial<AppState> | null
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
        let next: AppState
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
          if (replace === true) {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Zustand's replace overload requires a complete state.
            const fullRequested = requested as AppState
            const needsMutateCopy =
              transaction.hostStatuses !== undefined ||
              !fullRequested.agentStatusByPaneKey.sharesOwner(current.agentStatusByPaneKey)
            next = needsMutateCopy ? { ...fullRequested } : fullRequested
          } else {
            const base = get()
            const changed = readChangedPartial(base, requested)
            if (changed === null && transaction.hostStatuses === undefined) {
              return
            }
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: merged writes inherit all other fields from base state.
            next = (changed === null ? { ...base } : { ...base, ...changed }) as AppState
          }
          // Host statuses stage first: agent projection preparation reads the composed root write.
          stageHostStatusDraft(transaction, current, next)
          stagePairedDeviceIds(current, next, transaction.hostStatuses)
          agentDraft = agentStatuses.stage(current, next)
        } finally {
          transaction.hostStatuses = outerHostStatuses
        }
        agentStatuses.commit()
        write(next, true)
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
