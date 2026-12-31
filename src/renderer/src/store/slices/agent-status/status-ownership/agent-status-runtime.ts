import { createDraftOverlay } from '../../../status-transaction/draft-overlay'
import {
  recordDraft,
  replaceRecordEntries,
  type RecordDraft
} from '../../../record-transitions/keyed-record-transitions'
import type { AgentPaneConversationIdentity } from '../conversation/agent-pane-conversation'
import { removePaneKeys } from '../pane-authority/agent-status-pane-keyed-records'
import {
  applyAgentStatusBatchUpdate,
  buildAgentStatusBatchPatch
} from './agent-status-batch-update'
import { projectAgentPaneConversation } from '../conversation/agent-pane-conversation'
import { structuralValuesEqualIgnoringUndefined } from '#shared/collections/structural-value-equality'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'
import type {
  AgentStatusBatchTransaction,
  AgentStatusBatchUpdate,
  AgentStatusChange,
  AgentStatusChangeListener
} from '../contracts/agent-status-contract'
import type { AgentStatusSlice } from '../contracts/agent-status-slice-contract'
import type { GeneratedTabTitleUpdate } from '../../../terminals/tabs/presentation/terminal-tab-title-batch'
import { createFreshnessScheduler } from './agent-status-freshness-scheduler'

export type AgentStatusStateUpdate =
  | AppState
  | Partial<AppState>
  | ((state: AppState, changedPaneKeys: Set<string>) => AppState | Partial<AppState>)

export type AgentStatusRuntime = {
  projectConversation: typeof projectAgentPaneConversation
  storeOwner: { getState: () => AppState }
  get: () => AppState
  subscribeAgentStatusChanges: (listener: AgentStatusChangeListener) => () => void
  set: (update: AgentStatusStateUpdate) => void
  runAfterCommit: (effect: () => void) => void
  applyGeneratedTabTitleUpdate: (update: GeneratedTabTitleUpdate) => void
  requestFreshness: (acceptedInBatch: boolean) => void
  freshness: ReturnType<typeof createFreshnessScheduler>
  transactAgentStatuses: <Result>(
    operation: (transaction: AgentStatusBatchTransaction) => Result
  ) => Result
  clearSleepingAgentSessionsByPaneKey: (paneKeys: readonly string[]) => void
}

export function createAgentStatusRuntime(
  storeSet: AppStoreSet,
  storeGet: AppStoreGet,
  getActions: () => Pick<
    AgentStatusSlice,
    'setAgentStatus' | 'recordAgentProviderSession' | 'setAgentProgramStatus' | 'setAgentWaitReason'
  >
): AgentStatusRuntime {
  const listeners = new Set<AgentStatusChangeListener>()
  const pendingChanges: AgentStatusChange[][] = []
  let committing = 0
  let notifying = false
  let batchedPaneKeys: Set<string> | null = null
  const subscribeAgentStatusChanges = (listener: AgentStatusChangeListener): (() => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const flushChanges = (): void => {
    if (committing || notifying) {
      return
    }
    notifying = true
    try {
      for (const accepted of pendingChanges) {
        if (!accepted?.length) {
          continue
        }
        const currentListeners = [...listeners]
        for (const listener of currentListeners) {
          if (!listeners.has(listener)) {
            continue
          }
          try {
            listener(accepted)
          } catch (error) {
            console.error('Agent status observer failed', error)
          }
        }
      }
    } finally {
      pendingChanges.length = 0
      notifying = false
    }
  }
  const commit = (
    patch: AppState | Partial<AppState>,
    before: AppState,
    paneKeys: ReadonlySet<string>
  ): void => {
    const changes: AgentStatusChange[] = []
    const rows = patch.agentStatusByPaneKey ?? before.agentStatusByPaneKey
    let dismissed = before.dismissedThreadByPaneKey
    for (const paneKey of paneKeys) {
      const previous = before.agentStatusByPaneKey.get(paneKey)
      const current = rows.get(paneKey)
      if (!structuralValuesEqualIgnoringUndefined(previous, current)) {
        changes.push({ paneKey, previous, current })
        if (current && dismissed[paneKey]) {
          dismissed = removePaneKeys(dismissed, new Set([paneKey]))
        }
      }
    }
    committing++
    pendingChanges.push(changes)
    try {
      storeSet(
        dismissed === before.dismissedThreadByPaneKey
          ? patch
          : { ...patch, dismissedThreadByPaneKey: dismissed },
        false
      )
      if (storeGet() !== before) {
        freshness.noteChanges(changes)
      }
    } finally {
      // A middleware rejection before commit must never advertise accepted rows.
      if (storeGet() === before) {
        changes.length = 0
      }
      committing--
      flushChanges()
    }
  }
  let batchedAgentStatusState: AppState | null = null
  let batchedAgentStatusTouchedKeys: Set<keyof AppState> | null = null
  // Staged in-place mutations cannot signal changes by identity; count every accepted write.
  let batchedAgentStatusRevision = 0
  let batchedAgentStatusEffects: (() => void)[] | null = null
  let batchedGeneratedTabTitleUpdates: GeneratedTabTitleUpdate[] | null = null
  let batchedAgentStatusFreshnessRequested = false
  const get = (): AppState => batchedAgentStatusState ?? storeGet()

  let conversationDraft: RecordDraft<AgentPaneConversationIdentity> | null = null
  let conversationBuilt: AppState['agentConversationsByPaneKey'] | null = null
  const writeConversationEntry = (
    entries: AppState['agentConversationsByPaneKey'],
    key: string,
    value: AgentPaneConversationIdentity
  ): AppState['agentConversationsByPaneKey'] => {
    if (!batchedAgentStatusState) {
      return replaceRecordEntries(entries, [[key, value]])
    }
    if (!conversationDraft || entries !== conversationBuilt) {
      conversationDraft?.finish()
      conversationDraft = recordDraft(entries)
    }
    conversationDraft.set(key, value)
    conversationBuilt = conversationDraft.view()
    return conversationBuilt
  }
  const projectConversation: typeof projectAgentPaneConversation = (
    state,
    entry,
    _write,
    ...args
  ) => projectAgentPaneConversation(state, entry, writeConversationEntry, ...args)

  const set = (update: AgentStatusStateUpdate): void => {
    const staged = batchedAgentStatusState
    const before = staged ?? storeGet()
    const paneKeys = batchedPaneKeys ?? new Set<string>()
    const nextState = typeof update === 'function' ? update(before, paneKeys) : update
    if (staged === null) {
      commit(nextState, before, paneKeys)
      return
    }
    if (Object.is(nextState, staged)) {
      return
    }
    batchedAgentStatusRevision += 1
    const touched = batchedAgentStatusTouchedKeys
    if (touched) {
      for (const key in nextState) {
        if (Object.hasOwn(nextState, key)) {
          touched.add(key as keyof AppState)
        }
      }
    }
    Object.assign(staged, nextState)
  }

  const runAfterCommit = (effect: () => void): void => {
    if (batchedAgentStatusEffects) {
      batchedAgentStatusEffects.push(effect)
      return
    }
    effect()
  }

  const applyGeneratedTabTitleUpdate = (update: GeneratedTabTitleUpdate): void => {
    if (batchedGeneratedTabTitleUpdates) {
      batchedGeneratedTabTitleUpdates.push(update)
      return
    }
    if (update.options) {
      get().setGeneratedTabTitleFromAgentPrompt(update.paneKey, update.prompt, update.options)
    } else {
      get().setGeneratedTabTitleFromAgentPrompt(update.paneKey, update.prompt)
    }
  }

  const requestFreshness = (acceptedInBatch: boolean): void => {
    if (batchedAgentStatusState !== null) {
      batchedAgentStatusFreshnessRequested ||= acceptedInBatch
      return
    }
    freshness.scheduleDeferred()
  }

  const applyBatchedAgentStatusUpdate = (update: AgentStatusBatchUpdate): boolean => {
    if (!batchedAgentStatusState) {
      return false
    }
    const revisionBeforeUpdate = batchedAgentStatusRevision
    applyAgentStatusBatchUpdate(getActions(), update)
    return batchedAgentStatusRevision !== revisionBeforeUpdate
  }

  const batchTransaction: AgentStatusBatchTransaction = {
    getState: get,
    apply: applyBatchedAgentStatusUpdate,
    afterCommit: runAfterCommit
  }

  const transactAgentStatuses = <Result>(
    operation: (transaction: AgentStatusBatchTransaction) => Result
  ): Result => {
    if (batchedAgentStatusState) {
      return operation(batchTransaction)
    }
    const initialState = storeGet()
    const touchedKeys = new Set<keyof AppState>()
    const paneKeys = new Set<string>()
    batchedPaneKeys = paneKeys
    const revisionAtStart = batchedAgentStatusRevision
    batchedAgentStatusState = createDraftOverlay(initialState, Object.create(null))
    batchedAgentStatusTouchedKeys = touchedKeys
    batchedAgentStatusEffects = []
    batchedGeneratedTabTitleUpdates = []
    const clearBatchState = (): void => {
      conversationDraft = null
      conversationBuilt = null
      batchedPaneKeys = null
      batchedAgentStatusState = null
      batchedAgentStatusTouchedKeys = null
      batchedAgentStatusEffects = null
      batchedGeneratedTabTitleUpdates = null
      batchedAgentStatusFreshnessRequested = false
    }
    try {
      const result = operation(batchTransaction)
      const nextState = batchedAgentStatusState
      const effects = batchedAgentStatusEffects
      const generatedTabTitleUpdates = batchedGeneratedTabTitleUpdates
      const freshnessRequested = batchedAgentStatusFreshnessRequested
      const hasStagedWrites = batchedAgentStatusRevision !== revisionAtStart
      conversationDraft?.finish()
      clearBatchState()
      if (hasStagedWrites) {
        commit(
          buildAgentStatusBatchPatch(initialState, nextState, touchedKeys),
          initialState,
          paneKeys
        )
      }
      if (generatedTabTitleUpdates.length > 0) {
        storeGet().setGeneratedTabTitlesFromAgentPrompts(generatedTabTitleUpdates)
      }
      if (freshnessRequested) {
        freshness.scheduleDeferred()
      }
      for (const effect of effects) {
        effect()
      }
      return result
    } finally {
      clearBatchState()
    }
  }

  const freshness = createFreshnessScheduler({
    getStatusEntries: () => get().agentStatusByPaneKey,
    bumpEpochs: (keys = []) => {
      // Time-based staleness changes ordering without output; bump freshness/sort epochs at boundaries.
      set((s) => ({
        agentStatusByPaneKey: s.agentStatusByPaneKey.refresh(keys),
        agentStatusEpoch: s.agentStatusEpoch + 1,
        sortEpoch: s.sortEpoch + 1
      }))
    }
  })

  // Why: launch configs retire with the pane; a woken pane registers its config before consuming this record.
  const clearSleepingAgentSessionsByPaneKey = (paneKeys: readonly string[]): void => {
    if (paneKeys.length === 0) {
      return
    }
    const uniquePaneKeys = new Set(paneKeys)
    set((s) => {
      const nextSleeping = removePaneKeys(s.sleepingAgentSessionsByPaneKey, uniquePaneKeys)
      return nextSleeping === s.sleepingAgentSessionsByPaneKey
        ? s
        : { sleepingAgentSessionsByPaneKey: nextSleeping }
    })
  }

  return {
    projectConversation,
    subscribeAgentStatusChanges,
    storeOwner: { getState: storeGet },
    get,
    set,
    runAfterCommit,
    applyGeneratedTabTitleUpdate,
    requestFreshness,
    freshness,
    transactAgentStatuses,
    clearSleepingAgentSessionsByPaneKey
  }
}
