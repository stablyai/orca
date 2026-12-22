import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { DurableProfileStateMutation, StoreRuntimeState } from '../store-runtime-state'
import { readProfileStateDomain } from '../../profile-state/documents/profile-state-domain-reader'
import { chatHistoryDeletionUpdates } from '../../../../shared/settings/workspace-chat-history-settings'
import { retireAtRestCommandSettings } from '../../../native-chat/agent-session-wire/options/at-rest-command-context'
import { createAgentModelCatalogSettingsExpiry } from '../../../native-chat/agent-model-catalog/agent-model-catalog-account-expiry'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'

const trackedSwitches = [
  'experimentalAppRail',
  'experimentalActivityCenter',
  'appRailAutoHide',
  'showTasksButton',
  'showAutomationsButton',
  'showMobileButton',
  'showPluginsButton',
  'showSkillsButton',
  'showArtifactsButton',
  'deleteOrcaChatsWithWorkspace',
  'deleteAgentTranscriptsWithWorkspace'
] as const satisfies readonly (keyof GlobalSettings)[]
export type SwitchWrites = Partial<Record<(typeof trackedSwitches)[number], number>>

// A later explicit choice can match the pending value and still need to survive rollback.
export function recordSwitchWrites(writes: SwitchWrites, updates: Partial<GlobalSettings>): void {
  for (const key of trackedSwitches) {
    const legacyHistoryWrite =
      (key === 'deleteOrcaChatsWithWorkspace' || key === 'deleteAgentTranscriptsWithWorkspace') &&
      'deleteChatHistoryWithWorkspace' in updates
    if (key in updates || legacyHistoryWrite) {
      writes[key] = (writes[key] ?? 0) + 1
    }
  }
}

export const shouldRollbackSettingsOnIndeterminate = (
  updates: Partial<GlobalSettings>,
  enablingRail: boolean
): boolean => enablingRail || 'agentCliUpdateMode' in updates || 'agentHookAdmission' in updates

/** Restores the keys a failed flush wrote unless a later write already replaced them. */
export function createSettingsFlushRollback(
  runtime: {
    state: { settings: GlobalSettings }
    settingsChangeListeners: Set<
      (
        updates: Partial<GlobalSettings>,
        settings: GlobalSettings,
        originWebContentsId?: number
      ) => void
    >
  },
  switchWrites: SwitchWrites,
  previous: GlobalSettings,
  next: GlobalSettings,
  updates: Partial<GlobalSettings>
): () => void {
  const previousEntries = new Map(Object.entries(previous))
  const updateKeys = new Set(Object.keys(updates))
  const chatHistoryKeys = Object.keys(chatHistoryDeletionUpdates(previous, updates))
  const written = { ...switchWrites }
  return () => {
    const rollbackKeys = new Set([...updateKeys, ...chatHistoryKeys])
    for (const key of trackedSwitches) {
      if (switchWrites[key] !== written[key]) {
        rollbackKeys.delete(key)
      }
    }
    const currentEntries = new Map(Object.entries(runtime.state.settings))
    const nextEntries = new Map(Object.entries(next))
    const restoredUpdates: Record<string, unknown> = Object.fromEntries(
      Object.entries(previous).filter(
        ([key]) => rollbackKeys.has(key) && Object.is(currentEntries.get(key), nextEntries.get(key))
      )
    )
    const restoredSettings = { ...runtime.state.settings, ...restoredUpdates }
    for (const key of rollbackKeys) {
      if (!previousEntries.has(key) && Object.is(currentEntries.get(key), nextEntries.get(key))) {
        Reflect.deleteProperty(restoredSettings, key)
        restoredUpdates[key] = undefined
      }
    }
    if (rollbackKeys.has('experimentalAppRail') && !restoredSettings.experimentalAppRail) {
      restoredSettings.experimentalActivityCenter = false
    }
    if (chatHistoryKeys.length > 0) {
      // A concurrent settings write can change either part during the disk wait.
      restoredSettings.deleteChatHistoryWithWorkspace = chatHistoryDeletionUpdates(
        restoredSettings,
        { deleteOrcaChatsWithWorkspace: restoredSettings.deleteOrcaChatsWithWorkspace }
      ).deleteChatHistoryWithWorkspace
    }
    if (
      !('computerAwakeMode' in restoredUpdates) &&
      'keepComputerAwakeWhileAgentsRun' in restoredUpdates &&
      restoredSettings.computerAwakeMode !== undefined
    ) {
      restoredSettings.keepComputerAwakeWhileAgentsRun =
        restoredSettings.computerAwakeMode !== 'off'
    }
    createAgentModelCatalogSettingsExpiry(agentModelCatalogStore, runtime.state.settings)(
      restoredUpdates,
      restoredSettings
    )
    runtime.state.settings = restoredSettings
    // A settled read may have published the tentative value; broadcast the restored policy.
    if ('runtimePairingHttpsOnly' in restoredUpdates) {
      for (const listener of runtime.settingsChangeListeners) {
        try {
          listener(
            { runtimePairingHttpsOnly: restoredSettings.runtimePairingHttpsOnly },
            restoredSettings
          )
        } catch (error) {
          console.error('[preferences] Settings rollback listener failed:', error)
        }
      }
    }
    retireAtRestCommandSettings(updateKeys)
  }
}

type HttpsOnlyInFlight = { committed: GlobalSettings['runtimePairingHttpsOnly']; count: number }
const httpsOnlyInFlightByRuntime = new WeakMap<object, HttpsOnlyInFlight>()

// Offers and sync reads must observe the last durable policy, never a tentative live value.
export function settledRuntimePairingHttpsOnly(runtime: {
  state: { settings: GlobalSettings }
}): GlobalSettings['runtimePairingHttpsOnly'] {
  const inFlight = httpsOnlyInFlightByRuntime.get(runtime)
  return inFlight ? inFlight.committed : runtime.state.settings.runtimePairingHttpsOnly
}

function beginHttpsOnlyWrite(
  runtime: object,
  previous: GlobalSettings['runtimePairingHttpsOnly']
): HttpsOnlyInFlight {
  const inFlight = httpsOnlyInFlightByRuntime.get(runtime) ?? { committed: previous, count: 0 }
  inFlight.count++
  httpsOnlyInFlightByRuntime.set(runtime, inFlight)
  return inFlight
}

function settleHttpsOnlyWrite(
  runtime: { state: { settings: GlobalSettings } },
  inFlight: HttpsOnlyInFlight,
  succeeded: boolean
): void {
  if (succeeded) {
    inFlight.committed = runtime.state.settings.runtimePairingHttpsOnly
  }
  if (--inFlight.count === 0) {
    httpsOnlyInFlightByRuntime.delete(runtime)
  }
}

/** Committed HTTPS-only value from disk; null when the durable settings cannot be read. */
export function committedRuntimePairingHttpsOnly(location: {
  databaseFile: string
  profileId: string
}): GlobalSettings['runtimePairingHttpsOnly'] | null {
  const result = readProfileStateDomain(location.databaseFile, location.profileId, 'settings')
  if (result.kind === 'unreadable') {
    return null
  }
  if (result.kind === 'missing' || typeof result.value !== 'object' || result.value === null) {
    return result.kind === 'missing' ? undefined : null
  }
  const committed = Reflect.get(result.value, 'runtimePairingHttpsOnly')
  return typeof committed === 'boolean' ? committed : undefined
}

export function httpsOnlyWriteFor(
  previous: GlobalSettings,
  next: GlobalSettings
): {
  previous: GlobalSettings['runtimePairingHttpsOnly']
  next: GlobalSettings['runtimePairingHttpsOnly']
} {
  return { previous: previous.runtimePairingHttpsOnly, next: next.runtimePairingHttpsOnly }
}

// Disk holds the outcome of an indeterminate HTTPS-only write; roll back only on known failure.
export function reconcileHttpsOnlyAfterIndeterminate(
  runtime: Pick<StoreRuntimeState, 'profileStateLocation' | 'state'>,
  httpsOnlyWrite: ReturnType<typeof httpsOnlyWriteFor>,
  publish: (value: GlobalSettings['runtimePairingHttpsOnly']) => void
): void {
  const location = runtime.profileStateLocation
  const committed = location ? committedRuntimePairingHttpsOnly(location) : null
  const reconciled =
    committed === null
      ? httpsOnlyWrite.previous === true || httpsOnlyWrite.next === true
        ? true
        : httpsOnlyWrite.next
      : committed
  const live = runtime.state.settings.runtimePairingHttpsOnly
  if (!Object.is(live, httpsOnlyWrite.next) && !Object.is(live, httpsOnlyWrite.previous)) {
    return
  }
  runtime.state.settings = { ...runtime.state.settings, runtimePairingHttpsOnly: reconciled }
  try {
    publish(reconciled)
  } catch (error) {
    console.error('[preferences] Settings rollback listener failed:', error)
  }
}

export async function runDurableSettingsWrite(
  runtime: Pick<StoreRuntimeState, 'runDurableMutation' | 'state'>,
  updates: Partial<GlobalSettings>,
  mutate: () => DurableProfileStateMutation<undefined>
): Promise<void> {
  let inFlight: HttpsOnlyInFlight | undefined
  await runtime
    .runDurableMutation(() => {
      if ('runtimePairingHttpsOnly' in updates) {
        inFlight = beginHttpsOnlyWrite(runtime, runtime.state.settings.runtimePairingHttpsOnly)
      }
      return mutate()
    })
    .then(
      () => {
        if (inFlight) {
          settleHttpsOnlyWrite(runtime, inFlight, true)
        }
      },
      (error: unknown) => {
        if (inFlight) {
          settleHttpsOnlyWrite(runtime, inFlight, false)
        }
        throw error
      }
    )
}
