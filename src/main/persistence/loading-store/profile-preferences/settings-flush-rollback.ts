import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { DurableProfileStateMutation, StoreRuntimeState } from '../store-runtime-state'
import { resolveRecoveryWorkerPath } from '../../profile-state/writer/profile-state-writer-worker-path'
import { ProfileStateWriterThread } from '../../profile-state/writer/profile-state-writer-thread'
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
// Identifies the newest write (a newer one can match an older value) and resolves when it settles.
const httpsOnlyLatestWriteByRuntime = new WeakMap<object, Promise<void>>()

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
async function committedRuntimePairingHttpsOnly(location: {
  databaseFile: string
  profileId: string
}): Promise<boolean | undefined | null> {
  const path = await resolveRecoveryWorkerPath()
  return new Promise((resolve) => {
    const worker = new ProfileStateWriterThread(
      path,
      { ...location, command: 'readHttpsOnly' },
      {
        message: (value) =>
          resolve(typeof value === 'boolean' || value === undefined ? value : null),
        error: () => resolve(null),
        exit: () => resolve(null)
      }
    )
    const timer = setTimeout(() => {
      worker.terminate()
      resolve(null)
    }, 10000)
    void worker.exitPromise.then(() => clearTimeout(timer))
  })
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
export async function reconcileHttpsOnlyAfterIndeterminate(
  runtime: Pick<StoreRuntimeState, 'profileStateLocation' | 'state'>,
  httpsOnlyWrite: ReturnType<typeof httpsOnlyWriteFor>,
  publish: (value: GlobalSettings['runtimePairingHttpsOnly']) => void
): Promise<void> {
  const location = runtime.profileStateLocation
  const latestWriteAtStart = httpsOnlyLatestWriteByRuntime.get(runtime)
  // Enforce the stricter policy until the worker confirms the transaction outcome.
  const pending = beginHttpsOnlyWrite(runtime, true)
  pending.committed = true
  const committed = location
    ? await committedRuntimePairingHttpsOnly(location).catch(() => null)
    : null
  const latestWrite = httpsOnlyLatestWriteByRuntime.get(runtime)
  if (latestWrite !== latestWriteAtStart) {
    // The newer write may still fail, so read disk again once it settles; stay strict until then.
    void latestWrite?.then(() => {
      void reconcileHttpsOnlyAfterIndeterminate(runtime, httpsOnlyWrite, publish)
      settleHttpsOnlyWrite(runtime, pending, false)
    })
    return
  }
  settleHttpsOnlyWrite(runtime, pending, false)
  const reconciled = committed === null ? true : committed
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
  let markSettled: (() => void) | undefined
  await runtime
    .runDurableMutation(() => {
      if ('runtimePairingHttpsOnly' in updates) {
        inFlight = beginHttpsOnlyWrite(runtime, runtime.state.settings.runtimePairingHttpsOnly)
        const settled = new Promise<void>((resolve) => (markSettled = resolve))
        httpsOnlyLatestWriteByRuntime.set(runtime, settled)
      }
      return mutate()
    })
    .then(
      () => {
        if (inFlight) {
          settleHttpsOnlyWrite(runtime, inFlight, true)
        }
        markSettled?.()
      },
      (error: unknown) => {
        if (inFlight) {
          settleHttpsOnlyWrite(runtime, inFlight, false)
        }
        markSettled?.()
        throw error
      }
    )
}
