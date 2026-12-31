import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type {
  AtRestCommandChange,
  StructuredAgentSessionAtRestCommands
} from '../../../native-chat/agent-session-wire/options/structured-agent-session-at-rest-commands'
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

function noLiveAdapterError(sessionId: string): Error {
  return new Error(`no live structured adapter owns ${sessionId}`)
}

/**
 * Defers importing and instantiating a provider's adapter chunk until the first operation that
 * actually touches that provider (launch, text task, history repair, copy, or `/` command probe).
 */
export function createLazyStructuredAgentAdapter(
  options: LazyStructuredAgentAdapterOptions
): StructuredAgentRuntimeAdapter {
  const { capabilities } = options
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

  const requireLoaded = (sessionId: string): StructuredAgentRuntimeAdapter => {
    if (!loaded) {
      throw noLiveAdapterError(sessionId)
    }
    return loaded
  }

  const atRestCommands: StructuredAgentSessionAtRestCommands | undefined =
    capabilities.atRestCommands
      ? {
          read: (record) => {
            if (loaded) {
              return loaded.atRestCommands?.read(record)
            }
            void ensureLoaded()
              .then((adapter) => {
                adapter.atRestCommands?.read(record)
              })
              .catch(() => {})
            return undefined
          },
          snapshot: (record) =>
            loaded?.atRestCommands?.snapshot?.(record) ?? { commandsPending: false },
          settled: async (record, budgetMs, independent) => {
            const adapter = await ensureLoaded()
            const source = adapter.atRestCommands
            return source?.settled
              ? source.settled(record, budgetMs, independent)
              : source?.read(record)
          },
          onChange: (listener) => {
            const stop = loaded?.atRestCommands?.onChange(listener) ?? null
            atRestListeners.set(listener, stop)
            return () => {
              const currentStop = atRestListeners.get(listener)
              atRestListeners.delete(listener)
              currentStop?.()
            }
          },
          retireContext: (workspaceId) => loaded?.atRestCommands?.retireContext?.(workspaceId),
          closeAll: () => loaded?.atRestCommands?.closeAll?.() ?? Promise.resolve(),
          dispose: () => loaded?.atRestCommands?.dispose?.()
        }
      : undefined

  return {
    supportsLocation: (location) =>
      loaded?.supportsLocation
        ? loaded.supportsLocation(location)
        : options.supportsLocation(location),
    acquire: async (input) => (await ensureLoaded()).acquire(input),
    releaseAcquisition: (input) =>
      loaded?.releaseAcquisition ? loaded.releaseAcquisition(input) : Promise.resolve(false),
    hasOwnedAcquisition: (sessionId) => loaded?.hasOwnedAcquisition?.(sessionId) ?? false,
    stoppedAcquisition: (sessionId) => loaded?.stoppedAcquisition?.(sessionId),
    open: (input) => requireLoaded(input.sessionId).open(input),
    dispatch: (input) => requireLoaded(input.sessionId).dispatch(input),
    cancelTurn: (input) => requireLoaded(input.sessionId).cancelTurn(input),
    answerPrompt: (input) => requireLoaded(input.sessionId).answerPrompt(input),
    setOption: (input) => requireLoaded(input.sessionId).setOption(input),
    canSetOptionWhileIdle: (input) => loaded?.canSetOptionWhileIdle?.(input) ?? false,
    noteModelPick: (input) => loaded?.noteModelPick?.(input),
    captureMessageSteeringInputs: (input) =>
      loaded?.captureMessageSteeringInputs?.(input) ?? { kind: 'codex-unavailable' },
    projectOptions: (sessionId, opts) => loaded?.projectOptions?.(sessionId, opts),
    readOptions: (input) => {
      const reader = requireLoaded(input.sessionId).readOptions
      if (!reader) {
        throw new Error(`structured session ${input.sessionId} does not report options`)
      }
      return reader(input)
    },
    permissionModeRequiresAcquisition: (sessionId, mode) =>
      loaded?.permissionModeRequiresAcquisition?.(sessionId, mode),
    launchAccountKey: (sessionId) => loaded?.launchAccountKey?.(sessionId) ?? null,
    launchAuthRetired: (sessionId) => loaded?.launchAuthRetired?.(sessionId) ?? false,
    launchAuthSwitched: (sessionId) => loaded?.launchAuthSwitched?.(sessionId) ?? false,
    applyPermissionMode: (input) => loaded?.applyPermissionMode?.(input) ?? Promise.resolve(),
    permissionPickedWhileStarting: (input) => loaded?.permissionPickedWhileStarting?.(input),
    runningPermissionMode: (sessionId) => loaded?.runningPermissionMode?.(sessionId),
    permissionModeRefusedByPolicy: (sessionId, mode) =>
      loaded?.permissionModeRefusedByPolicy?.(sessionId, mode),
    permissionModePickRefused: (sessionId, mode) =>
      loaded?.permissionModePickRefused?.(sessionId, mode),
    permissionReplacementUnverifiable: (sessionId) =>
      loaded?.permissionReplacementUnverifiable?.(sessionId) ?? false,
    stopBackgroundTasks: (input) =>
      loaded?.stopBackgroundTasks?.(input) ?? Promise.resolve({ cancelled: false }),
    backgroundTaskStops: (sessionId) => loaded?.backgroundTaskStops?.(sessionId),
    usageLimitWork: (sessionId) => loaded?.usageLimitWork?.(sessionId),
    usageLimitResetRead: (sessionId, turnItemId) =>
      loaded?.usageLimitResetRead?.(sessionId, turnItemId),
    holdsDispatch: (sessionId) => loaded?.holdsDispatch?.(sessionId) ?? false,
    confirmIdle: (sessionId) => loaded?.confirmIdle?.(sessionId),
    awaitsSchedule: (sessionId, now, anyTime) =>
      loaded?.awaitsSchedule?.(sessionId, now, anyTime) ?? false,
    reconcileStaleChildWork: (sessionId) => loaded?.reconcileStaleChildWork?.(sessionId) ?? false,
    relayOpenWork: (sessionId, run) => loaded?.relayOpenWork?.(sessionId, run) ?? null,
    liveTurnId: (sessionId) => loaded?.liveTurnId?.(sessionId),
    promptCacheClock: (sessionId) => loaded?.promptCacheClock?.(sessionId) ?? null,
    keptLaunchOutgrown: (sessionId, outdated, owes) =>
      loaded?.keptLaunchOutgrown?.(sessionId, outdated, owes),
    requiresCliUpgradeRestart: (sessionId, fence, owes) =>
      loaded?.requiresCliUpgradeRestart?.(sessionId, fence, owes) ?? false,
    steeringMode: (sessionId) => loaded?.steeringMode?.(sessionId),
    takesSendNow: (sessionId) => loaded?.takesSendNow?.(sessionId) ?? false,
    queueBoundaryState: (sessionId) => loaded?.queueBoundaryState?.(sessionId),
    requiresModelTransitionRestart: (input) =>
      loaded?.requiresModelTransitionRestart?.(input) ?? false,
    capturePendingOutput: (input) => loaded?.capturePendingOutput?.(input),
    heldSends: (sessionId) => loaded?.heldSends?.(sessionId),
    holdsLiveProviderProcess: (sessionId, gen) =>
      loaded?.holdsLiveProviderProcess?.(sessionId, gen) ?? false,
    startupEnding: (sessionId, gen) => loaded?.startupEnding?.(sessionId, gen),
    endedBeforeAcquire: (sessionId, gen) => loaded?.endedBeforeAcquire?.(sessionId, gen) ?? false,
    retireStartup: (sessionId, gen) => loaded?.retireStartup?.(sessionId, gen),
    awaitStoppedRequestEnd: (sessionId, stoppedAt) =>
      loaded?.awaitStoppedRequestEnd?.(sessionId, stoppedAt) ?? Promise.resolve(),
    routePromptCancel: (input) => loaded?.routePromptCancel?.(input),
    dismissPrompt: (input) => loaded?.dismissPrompt?.(input) ?? Promise.resolve(),
    readCommands: (sessionId) => loaded?.readCommands?.(sessionId),
    commandsPending: (sessionId, includeRecovery) =>
      loaded?.commandsPending?.(sessionId, includeRecovery),
    refreshCommands: (sessionId) => loaded?.refreshCommands?.(sessionId) ?? Promise.resolve(),
    prepareChatDelete: (sessionId, roots) =>
      loaded?.prepareChatDelete?.(sessionId, roots) ?? Promise.resolve(),
    readOwnTitle: (sessionId) => loaded?.readOwnTitle?.(sessionId) ?? Promise.resolve(null),
    closeSession: (...args) => loaded?.closeSession?.(...args) ?? Promise.resolve(false),
    forceCloseSession: (...args) =>
      (loaded?.forceCloseSession ?? loaded?.closeSession)?.(...args) ?? Promise.resolve(false),
    disposeSession: (...args) =>
      (loaded?.disposeSession ?? loaded?.closeSession)?.(...args) ?? Promise.resolve(false),
    acknowledgeSessionRelease: (sessionId, acq) =>
      loaded?.acknowledgeSessionRelease?.(sessionId, acq),
    stopProviderNaming: () => loaded?.stopProviderNaming?.(),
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
    },
    ...(atRestCommands ? { atRestCommands } : {}),
    ...(capabilities.settlePermissionTransition
      ? {
          settlePermissionTransition: (input) =>
            loaded?.settlePermissionTransition?.(input) ?? Promise.resolve(true)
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
            loaded?.rewindSupport?.(sessionId, agent) ?? { supported: true },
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
            loaded?.rewindSupport?.(sessionId, agent) ?? { supported: true },
          forkForRewind: async (input) =>
            (await ensureLoaded()).forkForRewind?.(input) ?? { ok: false, reason: 'unsupported' }
        }
      : {}),
    ...(capabilities.generateText
      ? { generateText: async (input) => (await ensureLoaded()).generateText!(input) }
      : {}),
    ...(capabilities.interruptTurn
      ? {
          supportsTurnInterrupt: (sessionId, agent) =>
            loaded?.supportsTurnInterrupt ? loaded.supportsTurnInterrupt(sessionId, agent) : true,
          interruptTurn: (input) =>
            loaded?.interruptTurn?.(input) ??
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
      ? { forgetAtRestHistory: (sessionId) => loaded?.forgetAtRestHistory?.(sessionId) }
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
