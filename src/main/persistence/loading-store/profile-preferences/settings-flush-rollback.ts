import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { chatHistoryDeletionUpdates } from '../../../../shared/settings/workspace-chat-history-settings'
import { retireAtRestCommandSettings } from '../../../native-chat/agent-session-wire/options/at-rest-command-context'
import { createAgentModelCatalogSettingsExpiry } from '../../../native-chat/agent-model-catalog/agent-model-catalog-account-expiry'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  PROTECTED_SECRET_SLOT,
  type ProtectedSecretPersistence
} from '../../../credentials/protected-secret-persistence'
import {
  CredentialProtectionRefusedError,
  credentialProtectionRefusalMessage,
  isOsBackedCredentialProtectionRequired,
  isTrustedOsBackedSealing
} from '../../../../shared/secure-storage/credential-protection-requirement'
import type { DurableProfileStateMutation } from '../store-runtime-state'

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

/**
 * Surfaces a cookie replacement the flush could not seal (the writer kept the prior blob)
 * instead of letting the form report a save that never became durable. The in-memory
 * value stays, so the form's Retry re-attempts the exact replacement.
 */
export function assertCookieReplacementDurable(
  protectedSecrets: Pick<ProtectedSecretPersistence, 'hasPendingEncryptionFor'>,
  requestedCookie: unknown
): void {
  if (
    typeof requestedCookie !== 'string' ||
    !requestedCookie ||
    !protectedSecrets.hasPendingEncryptionFor(PROTECTED_SECRET_SLOT.opencodeSessionCookie)
  ) {
    return
  }
  if (isOsBackedCredentialProtectionRequired() && !isTrustedOsBackedSealing()) {
    throw new CredentialProtectionRefusedError(
      credentialProtectionRefusalMessage('the secret store does not report OS-keychain sealing')
    )
  }
  throw new Error(
    'OpenCode session cookie could not be saved because secret storage is unavailable. ' +
      'Your existing cookie was left unchanged; try again once secret storage is available.'
  )
}

/** The cookie plaintext the retained sealed blob already holds, for Cancel restores. */
export function retainedOpencodeCookiePlaintext(runtime: {
  protectedSecrets: Pick<ProtectedSecretPersistence, 'retainedPlaintext'>
}): string | undefined {
  return runtime.protectedSecrets.retainedPlaintext(PROTECTED_SECRET_SLOT.opencodeSessionCookie)
}

/** The requested keys whose values a settings update actually changed. */
export function changedSettingsEntries(
  previous: GlobalSettings,
  next: GlobalSettings,
  updates: Partial<GlobalSettings>
): [string, unknown][] {
  const previousEntries = new Map(Object.entries(previous))
  const updateKeys = new Set(Object.keys(updates))
  return Object.entries(next).filter(
    ([key, value]) => updateKeys.has(key) && !Object.is(previousEntries.get(key), value)
  )
}

/**
 * Runs a settings update, recording a credential-protection refusal for the
 * caller to throw after the durable runner returns instead of inside it.
 */
export function applyUpdateCapturingRefusal(
  run: () => GlobalSettings,
  refusalBox: { refusal?: CredentialProtectionRefusedError }
): GlobalSettings | undefined {
  try {
    return run()
  } catch (error) {
    if (!(error instanceof CredentialProtectionRefusedError)) {
      throw error
    }
    refusalBox.refusal = error
    return undefined
  }
}

export const shouldRollbackSettingsOnIndeterminate = (
  updates: Partial<GlobalSettings>,
  enablingRail: boolean
): boolean => enablingRail || 'agentCliUpdateMode' in updates || 'agentHookAdmission' in updates

/**
 * The durable mutation for a settings flush: never let a later unrelated flush
 * persist an unconfirmed choice, and republish live changes after a rail rollback.
 */
export function createSettingsFlushMutation(
  context: {
    runtime: { state: { settings: GlobalSettings } }
    switchWrites: SwitchWrites
  },
  previous: GlobalSettings,
  next: GlobalSettings,
  updates: Partial<GlobalSettings>,
  enablingRail: boolean,
  publishLiveChanges: () => void
): DurableProfileStateMutation<undefined> {
  const rollback = createSettingsFlushRollback(
    context.runtime,
    context.switchWrites,
    previous,
    next,
    updates
  )
  return {
    value: undefined,
    writtenHostIds: [],
    rollback: () => {
      rollback()
      // A later matching edit looked unchanged against the tentative settings.
      if (enablingRail) {
        try {
          publishLiveChanges()
        } catch (error) {
          console.error('[preferences] Settings rollback listener failed:', error)
        }
      }
    },
    rollbackOnIndeterminate: shouldRollbackSettingsOnIndeterminate(updates, enablingRail)
  }
}

/** Restores the keys a failed flush wrote unless a later write already replaced them. */
export function createSettingsFlushRollback(
  runtime: { state: { settings: GlobalSettings } },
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
    retireAtRestCommandSettings(updateKeys)
  }
}
