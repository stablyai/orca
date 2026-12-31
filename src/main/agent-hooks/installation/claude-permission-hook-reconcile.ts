import { claudeLaunchSettingsSkipPermissionGuard } from '#shared/agent-launch/permissions/claude-permission-guard-skip'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { pendingAgentHookBirthProof } from './agent-hook-birth-proof'
import { recordManagedHookInstallFailure } from './install-telemetry'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'

type WatchedSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>
type SettingsStore = {
  getSettings: () => WatchedSettings
  onSettingsChanged?: (
    listener: (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
  ) => () => void
}

/** Drops or restores Orca's PermissionRequest hook when the user adds or removes the variable it disables. */
export function watchClaudePermissionHookSettings(
  store: SettingsStore,
  isQuitting: () => boolean
): () => void {
  let skips = claudeLaunchSettingsSkipPermissionGuard(store.getSettings())
  let work = Promise.resolve()
  const allowed = () =>
    !isQuitting() && isAgentStatusHooksEnabledForAgent(store.getSettings(), 'claude')
  const reconcile = async () => {
    if (!allowed()) {
      return
    }
    const controls = await import('./managed-agent-hook-controls')
    const [current] = await controls.getManagedAgentHookStatuses(['claude'])
    if (!current?.managedHooksPresent || !allowed()) {
      return
    }
    await controls.installManagedAgentHooks(store.getSettings(), {
      agents: ['claude'],
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: allowed
    })
    getClaudeProfileRouter()?.publish()
  }
  const unsubscribe = store.onSettingsChanged?.((_updates, settings) => {
    const next = claudeLaunchSettingsSkipPermissionGuard(settings)
    if (next === skips) {
      return
    }
    skips = next
    // A startup pass still held by the new-profile check reads the latest settings itself.
    if (pendingAgentHookBirthProof()) {
      return
    }
    // One at a time, each on the latest settings, so a quick on and off ends off.
    work = work
      .then(reconcile)
      .catch((error: unknown) =>
        console.warn("[agent-hooks] failed to update Claude's permission request hook:", error)
      )
  })
  return () => unsubscribe?.()
}
