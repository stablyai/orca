import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type {
  AtRestCommandChange,
  StructuredAgentSessionAtRestCommands
} from '../../../native-chat/agent-session-wire/options/structured-agent-session-at-rest-commands'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { StructuredAgentRuntimeAdapter } from './structured-agent-runtime-registration-types'

export type LazyAdapterCapabilityFlags = {
  atRestCommands?: boolean
  copyConversation?: boolean
  compact?: boolean
  changeThreadGoal?: boolean
  rewind?: boolean
  forkForRewind?: boolean
  generateText?: boolean
  interruptTurn?: boolean
  settlePermissionTransition?: boolean
  readAccountUsage?: boolean
  manageMcp?: boolean
  mcpApps?: boolean
  approveAutoReviewDenial?: boolean
  catchUpGoneRun?: boolean
  proveGoneRunUsageLimit?: boolean
  reconcileAtRestHistory?: boolean
  proveExternalHistoryAdvance?: boolean
  forgetAtRestHistory?: boolean
  renameProviderSession?: boolean
  nameProviderConversation?: boolean
}

type LazyStructuredAgentAdapterOptions = {
  supportsLocation: (location: AgentSessionExecutionLocation) => boolean
  capabilities: LazyAdapterCapabilityFlags
  load: () => Promise<StructuredAgentRuntimeAdapter>
}

type LazyAdapterState = {
  getLoaded: () => StructuredAgentRuntimeAdapter | null
  requireLoaded: (sessionId: string) => StructuredAgentRuntimeAdapter
  ensureLoaded: () => Promise<StructuredAgentRuntimeAdapter>
}

function createLazyAtRestCommands(
  state: LazyAdapterState,
  listeners: Map<(change?: AtRestCommandChange) => void, (() => void) | null>
): StructuredAgentSessionAtRestCommands {
  return {
    read: (record) => {
      const adapter = state.getLoaded()
      if (adapter) {
        return adapter.atRestCommands?.read(record)
      }
      void state
        .ensureLoaded()
        .then((loaded) => {
          loaded.atRestCommands?.read(record)
        })
        .catch(() => {})
      return undefined
    },
    snapshot: (record) =>
      state.getLoaded()?.atRestCommands?.snapshot?.(record) ?? { commandsPending: false },
    settled: async (record, budgetMs, independent) => {
      const source = (await state.ensureLoaded()).atRestCommands
      return source?.settled ? source.settled(record, budgetMs, independent) : source?.read(record)
    },
    onChange: (listener) => {
      const stop = state.getLoaded()?.atRestCommands?.onChange(listener) ?? null
      listeners.set(listener, stop)
      return () => {
        const currentStop = listeners.get(listener)
        listeners.delete(listener)
        currentStop?.()
      }
    },
    retireContext: (workspaceId) => state.getLoaded()?.atRestCommands?.retireContext?.(workspaceId),
    closeAll: () => state.getLoaded()?.atRestCommands?.closeAll?.() ?? Promise.resolve(),
    dispose: () => state.getLoaded()?.atRestCommands?.dispose?.()
  }
}

function buildOptionalLazyAdapterMethods(
  capabilities: LazyAdapterCapabilityFlags,
  state: LazyAdapterState
): Partial<StructuredAgentRuntimeAdapter> {
  const { getLoaded, requireLoaded, ensureLoaded } = state
  return {
    ...(capabilities.settlePermissionTransition
      ? {
          settlePermissionTransition: (input) =>
            getLoaded()?.settlePermissionTransition?.(input) ?? Promise.resolve(true)
        }
      : {}),
    ...(capabilities.copyConversation
      ? { copyConversation: async (input) => (await ensureLoaded()).copyConversation!(input) }
      : {}),
    ...(capabilities.compact
      ? {
          compact: (input) => {
            const compact = requireLoaded(input.sessionId).compact
            if (!compact) {
              throw new Error('Compaction is unavailable for this provider.')
            }
            return compact(input)
          }
        }
      : {}),
    ...(capabilities.changeThreadGoal
      ? {
          changeThreadGoal: (input) =>
            requireLoaded(input.sessionId).changeThreadGoal?.(input) ??
            Promise.resolve({ ok: false, rejected: 'Goals are unavailable for this provider.' })
        }
      : {}),
    ...(capabilities.rewind
      ? {
          rewindSupport: (sessionId, agent) =>
            getLoaded()?.rewindSupport?.(sessionId, agent) ?? { supported: true },
          prepareRewind: (input) =>
            requireLoaded(input.sessionId).prepareRewind?.(input) ??
            Promise.resolve({ ok: false, reason: 'unsupported' }),
          rewind: (input) =>
            requireLoaded(input.sessionId).rewind?.(input) ??
            Promise.resolve({ ok: false, reason: 'unsupported' }),
          recoverRewind: (input) =>
            requireLoaded(input.sessionId).recoverRewind?.(input) ??
            Promise.resolve({ ok: false, reason: 'unsupported' })
        }
      : {}),
    ...(capabilities.forkForRewind
      ? {
          rewindSupport: (sessionId, agent) =>
            getLoaded()?.rewindSupport?.(sessionId, agent) ?? { supported: true },
          forkForRewind: async (input) =>
            (await ensureLoaded()).forkForRewind?.(input) ?? { ok: false, reason: 'unsupported' }
        }
      : {}),
    ...(capabilities.generateText
      ? { generateText: async (input) => (await ensureLoaded()).generateText!(input) }
      : {}),
    ...(capabilities.interruptTurn
      ? {
          supportsTurnInterrupt: (sessionId, agent) => {
            const adapter = getLoaded()
            return adapter?.supportsTurnInterrupt
              ? adapter.supportsTurnInterrupt(sessionId, agent)
              : true
          },
          interruptTurn: (input) =>
            getLoaded()?.interruptTurn?.(input) ??
            Promise.resolve({ cancelled: false, refusal: { turnNotRunning: true } })
        }
      : {}),
    ...(capabilities.readAccountUsage
      ? {
          readAccountUsage: async (record, signal) =>
            (await ensureLoaded()).readAccountUsage!(record, signal)
        }
      : {}),
    ...(capabilities.manageMcp
      ? {
          manageMcp: async (record, operation) =>
            (await ensureLoaded()).manageMcp!(record, operation)
        }
      : {}),
    ...(capabilities.mcpApps
      ? {
          mcpApps: {
            callTool: (sessionId, call) =>
              requireLoaded(sessionId).mcpApps!.callTool(sessionId, call),
            readResource: (sessionId, read) =>
              requireLoaded(sessionId).mcpApps!.readResource(sessionId, read)
          }
        }
      : {}),
    ...(capabilities.approveAutoReviewDenial
      ? {
          approveAutoReviewDenial: async (input) =>
            (await ensureLoaded()).approveAutoReviewDenial!(input)
        }
      : {}),
    ...(capabilities.catchUpGoneRun
      ? { catchUpGoneRun: async (input) => (await ensureLoaded()).catchUpGoneRun!(input) }
      : {}),
    ...(capabilities.proveGoneRunUsageLimit
      ? {
          proveGoneRunUsageLimit: async (input) =>
            (await ensureLoaded()).proveGoneRunUsageLimit!(input)
        }
      : {}),
    ...(capabilities.reconcileAtRestHistory
      ? {
          reconcileAtRestHistory: async (input) =>
            (await ensureLoaded()).reconcileAtRestHistory!(input)
        }
      : {}),
    ...(capabilities.proveExternalHistoryAdvance
      ? {
          proveExternalHistoryAdvance: async (input) =>
            (await ensureLoaded()).proveExternalHistoryAdvance!(input)
        }
      : {}),
    ...(capabilities.forgetAtRestHistory
      ? { forgetAtRestHistory: (sessionId) => getLoaded()?.forgetAtRestHistory?.(sessionId) }
      : {}),
    ...(capabilities.renameProviderSession
      ? {
          renameProviderSession: async (input) =>
            (await ensureLoaded()).renameProviderSession!(input)
        }
      : {}),
    ...(capabilities.nameProviderConversation
      ? {
          nameProviderConversation: (input) =>
            ensureLoaded().then((adapter) => adapter.nameProviderConversation?.(input))
        }
      : {})
  }
}

function buildCoreLazyAdapterMethods(
  options: LazyStructuredAgentAdapterOptions,
  state: LazyAdapterState
): Omit<
  StructuredAgentRuntimeAdapter,
  | 'closeAll'
  | 'drainObservedExits'
  | 'drainPendingWrites'
  | 'promptSuggestionInterestChanged'
  | 'promptSuggestionReaderExpected'
> {
  const { getLoaded, requireLoaded, ensureLoaded } = state
  return {
    supportsLocation: (location) => {
      const adapter = getLoaded()
      return adapter?.supportsLocation
        ? adapter.supportsLocation(location)
        : options.supportsLocation(location)
    },
    acquire: async (input) => {
      let adapter: StructuredAgentRuntimeAdapter
      try {
        adapter = await ensureLoaded()
      } catch (error) {
        throw new AgentSessionPreSpawnError(error)
      }
      return adapter.acquire(input)
    },
    releaseAcquisition: async (input) => {
      const adapter = getLoaded()
      if (!adapter) {
        // An adapter that was never loaded cannot hold a live child for this session.
        return true
      }
      return adapter.releaseAcquisition ? adapter.releaseAcquisition(input) : true
    },
    hasOwnedAcquisition: (sessionId) => getLoaded()?.hasOwnedAcquisition?.(sessionId) ?? false,
    stoppedAcquisition: (sessionId) => getLoaded()?.stoppedAcquisition?.(sessionId),
    open: (input) => requireLoaded(input.sessionId).open(input),
    dispatch: (input) => requireLoaded(input.sessionId).dispatch(input),
    cancelTurn: (input) => requireLoaded(input.sessionId).cancelTurn(input),
    answerPrompt: (input) => requireLoaded(input.sessionId).answerPrompt(input),
    setOption: (input) => requireLoaded(input.sessionId).setOption(input),
    canSetOptionWhileIdle: (input) => getLoaded()?.canSetOptionWhileIdle?.(input) ?? false,
    noteModelPick: (input) => getLoaded()?.noteModelPick?.(input),
    captureMessageSteeringInputs: (input) =>
      getLoaded()?.captureMessageSteeringInputs?.(input) ?? { kind: 'codex-unavailable' },
    projectOptions: (sessionId, opts) => getLoaded()?.projectOptions?.(sessionId, opts),
    readOptions: (input) => {
      const reader = requireLoaded(input.sessionId).readOptions
      if (!reader) {
        throw new Error(`structured session ${input.sessionId} does not report options`)
      }
      return reader(input)
    },
    permissionModeRequiresAcquisition: (sessionId, mode) =>
      getLoaded()?.permissionModeRequiresAcquisition?.(sessionId, mode),
    launchAccountKey: (sessionId) => getLoaded()?.launchAccountKey?.(sessionId) ?? null,
    launchAuthRetired: (sessionId) => getLoaded()?.launchAuthRetired?.(sessionId) ?? false,
    launchAuthSwitched: (sessionId) => getLoaded()?.launchAuthSwitched?.(sessionId) ?? false,
    applyPermissionMode: (input) => getLoaded()?.applyPermissionMode?.(input) ?? Promise.resolve(),
    permissionPickedWhileStarting: (input) => getLoaded()?.permissionPickedWhileStarting?.(input),
    runningPermissionMode: (sessionId) => getLoaded()?.runningPermissionMode?.(sessionId),
    permissionModeRefusedByPolicy: (sessionId, mode) =>
      getLoaded()?.permissionModeRefusedByPolicy?.(sessionId, mode),
    permissionModePickRefused: (sessionId, mode) =>
      getLoaded()?.permissionModePickRefused?.(sessionId, mode),
    permissionReplacementUnverifiable: (sessionId) =>
      getLoaded()?.permissionReplacementUnverifiable?.(sessionId) ?? false,
    stopBackgroundTasks: (input) =>
      getLoaded()?.stopBackgroundTasks?.(input) ?? Promise.resolve({ cancelled: false }),
    backgroundTaskStops: (sessionId) => getLoaded()?.backgroundTaskStops?.(sessionId),
    usageLimitWork: (sessionId) => getLoaded()?.usageLimitWork?.(sessionId),
    usageLimitResetRead: (sessionId, turnItemId) =>
      getLoaded()?.usageLimitResetRead?.(sessionId, turnItemId),
    holdsDispatch: (sessionId) => getLoaded()?.holdsDispatch?.(sessionId) ?? false,
    confirmIdle: (sessionId) => getLoaded()?.confirmIdle?.(sessionId),
    awaitsSchedule: (sessionId, now, anyTime) =>
      getLoaded()?.awaitsSchedule?.(sessionId, now, anyTime) ?? false,
    reconcileStaleChildWork: (sessionId) =>
      getLoaded()?.reconcileStaleChildWork?.(sessionId) ?? false,
    relayOpenWork: (sessionId, run) => getLoaded()?.relayOpenWork?.(sessionId, run) ?? null,
    liveTurnId: (sessionId) => getLoaded()?.liveTurnId?.(sessionId),
    promptCacheClock: (sessionId) => getLoaded()?.promptCacheClock?.(sessionId) ?? null,
    keptLaunchOutgrown: (sessionId, outdated, owes) =>
      getLoaded()?.keptLaunchOutgrown?.(sessionId, outdated, owes),
    requiresCliUpgradeRestart: (sessionId, fence, owes) =>
      getLoaded()?.requiresCliUpgradeRestart?.(sessionId, fence, owes) ?? false,
    steeringMode: (sessionId) => getLoaded()?.steeringMode?.(sessionId),
    takesSendNow: (sessionId) => getLoaded()?.takesSendNow?.(sessionId) ?? false,
    queueBoundaryState: (sessionId) => getLoaded()?.queueBoundaryState?.(sessionId),
    requiresModelTransitionRestart: (input) =>
      getLoaded()?.requiresModelTransitionRestart?.(input) ?? false,
    capturePendingOutput: (input) => getLoaded()?.capturePendingOutput?.(input),
    heldSends: (sessionId) => getLoaded()?.heldSends?.(sessionId),
    holdsLiveProviderProcess: (sessionId, gen) =>
      getLoaded()?.holdsLiveProviderProcess?.(sessionId, gen) ?? false,
    startupEnding: (sessionId, gen) => getLoaded()?.startupEnding?.(sessionId, gen),
    endedBeforeAcquire: (sessionId, gen) =>
      getLoaded()?.endedBeforeAcquire?.(sessionId, gen) ?? false,
    retireStartup: (sessionId, gen) => getLoaded()?.retireStartup?.(sessionId, gen),
    awaitStoppedRequestEnd: (sessionId, stoppedAt) =>
      getLoaded()?.awaitStoppedRequestEnd?.(sessionId, stoppedAt) ?? Promise.resolve(),
    routePromptCancel: (input) => getLoaded()?.routePromptCancel?.(input),
    dismissPrompt: (input) => getLoaded()?.dismissPrompt?.(input) ?? Promise.resolve(),
    readCommands: (sessionId) => getLoaded()?.readCommands?.(sessionId),
    commandsPending: (sessionId, includeRecovery) =>
      getLoaded()?.commandsPending?.(sessionId, includeRecovery),
    refreshCommands: (sessionId) => getLoaded()?.refreshCommands?.(sessionId) ?? Promise.resolve(),
    prepareChatDelete: (sessionId, roots) =>
      getLoaded()?.prepareChatDelete?.(sessionId, roots) ?? Promise.resolve(),
    readOwnTitle: (sessionId) => getLoaded()?.readOwnTitle?.(sessionId) ?? Promise.resolve(null),
    closeSession: (...args) => getLoaded()?.closeSession?.(...args) ?? Promise.resolve(false),
    forceCloseSession: (...args) => {
      const adapter = getLoaded()
      return (
        (adapter?.forceCloseSession ?? adapter?.closeSession)?.(...args) ?? Promise.resolve(false)
      )
    },
    disposeSession: (...args) => {
      const adapter = getLoaded()
      return (adapter?.disposeSession ?? adapter?.closeSession)?.(...args) ?? Promise.resolve(false)
    },
    acknowledgeSessionRelease: (sessionId, acq) =>
      getLoaded()?.acknowledgeSessionRelease?.(sessionId, acq),
    stopProviderNaming: () => getLoaded()?.stopProviderNaming?.()
  }
}

/**
 * Defers importing and instantiating a provider's adapter chunk until the first operation that
 * actually touches that provider (launch, text task, history repair, copy, or `/` command probe).
 */
export function createLazyStructuredAgentAdapter(
  options: LazyStructuredAgentAdapterOptions
): StructuredAgentRuntimeAdapter {
  let loaded: StructuredAgentRuntimeAdapter | null = null
  let loading: Promise<StructuredAgentRuntimeAdapter> | null = null
  let closed = false
  const atRestListeners = new Map<(change?: AtRestCommandChange) => void, (() => void) | null>()
  const pendingSuggestionInterest = new Map<string, boolean>()
  const pendingSuggestionExpected = new Set<string>()

  const attachLoadedSideEffects = (adapter: StructuredAgentRuntimeAdapter): void => {
    for (const [listener, existingStop] of atRestListeners) {
      if (!existingStop && adapter.atRestCommands) {
        atRestListeners.set(listener, adapter.atRestCommands.onChange(listener))
      }
    }
    for (const [sessionId, wanted] of pendingSuggestionInterest) {
      adapter.promptSuggestionInterestChanged?.(sessionId, wanted)
    }
    pendingSuggestionInterest.clear()
    for (const sessionId of pendingSuggestionExpected) {
      adapter.promptSuggestionReaderExpected?.(sessionId)
    }
    pendingSuggestionExpected.clear()
  }

  const ensureLoaded = (): Promise<StructuredAgentRuntimeAdapter> => {
    if (loaded) {
      return Promise.resolve(loaded)
    }
    if (!loading) {
      loading = options
        .load()
        .then((adapter) => {
          loaded = adapter
          attachLoadedSideEffects(adapter)
          if (closed) {
            void adapter.closeAll().catch(() => {})
          }
          return adapter
        })
        .catch((error) => {
          loading = null
          throw error
        })
    }
    return loading
  }

  const state: LazyAdapterState = {
    getLoaded: () => loaded,
    requireLoaded: (sessionId) => {
      if (!loaded) {
        throw new Error(`no live structured adapter owns ${sessionId}`)
      }
      return loaded
    },
    ensureLoaded
  }

  return {
    ...buildCoreLazyAdapterMethods(options, state),
    ...buildOptionalLazyAdapterMethods(options.capabilities, state),
    ...(options.capabilities.atRestCommands
      ? { atRestCommands: createLazyAtRestCommands(state, atRestListeners) }
      : {}),
    promptSuggestionInterestChanged: (sessionId, wanted) => {
      if (loaded) {
        loaded.promptSuggestionInterestChanged?.(sessionId, wanted)
      } else if (wanted) {
        pendingSuggestionInterest.set(sessionId, true)
      } else {
        pendingSuggestionInterest.delete(sessionId)
      }
    },
    promptSuggestionReaderExpected: (sessionId) => {
      if (loaded) {
        loaded.promptSuggestionReaderExpected?.(sessionId)
      } else {
        pendingSuggestionExpected.add(sessionId)
      }
    },
    closeAll: async () => {
      closed = true
      const current = loaded ?? (loading ? await loading.catch(() => null) : null)
      await current?.closeAll()
    },
    drainObservedExits: async () => {
      await loaded?.drainObservedExits?.()
    },
    drainPendingWrites: async () => {
      await loaded?.drainPendingWrites?.()
    }
  }
}
