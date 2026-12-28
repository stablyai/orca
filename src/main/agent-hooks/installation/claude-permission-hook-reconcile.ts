import { claudeLaunchSettingsSkipPermissionGuard } from '#shared/agent-launch/permissions/claude-permission-guard-skip'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { pendingAgentHookBirthProof } from './agent-hook-birth-proof'
import { captureAgentHookLaunch } from './agent-hook-launch-state'
import type { installManagedAgentHooks } from './managed-agent-hook-controls'
import { lastHookOutcome } from './managed-agent-hook-status-report'

type WatchedSettings = NonNullable<Parameters<typeof installManagedAgentHooks>[0]>
type SettingsStore = {
  getSettings: () => WatchedSettings
  onSettingsChanged?: (
    listener: (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
  ) => () => void
}

/** Edit just the approval event of an existing terminal installation, never start one in Settings. */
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
    const current = captureAgentHookLaunch('claude')
    const { serializeManagedAgentHookWork } = await import('./managed-agent-hook-controls')
    await serializeManagedAgentHookWork(async () => {
      const active = lastHookOutcome('claude')
      const intended = skips
      const valid = () =>
        current() && allowed() && intended === skips && active === lastHookOutcome('claude')
      if (!active || !valid()) {
        return
      }
      const { claudeLaunchVersions } = await import('./managed-hook-launch-cache')
      const { claudeHasPermissionGuardSkip } =
        await import('../../claude/cli-capabilities/claude-hook-event-versions')
      const probe = claudeLaunchVersions.get(active)
      if (!probe || !claudeHasPermissionGuardSkip(probe.version) || !(await probe.current())) {
        return
      }
      const { updateInstalledClaudeApproval } =
        await import('../../claude/hooks/claude-installed-approval')
      const retire = await updateInstalledClaudeApproval(
        active.configPath,
        store.getSettings(),
        valid
      )
      if (retire !== undefined && valid()) {
        await getClaudeProfileRouter()?.updateTerminalApproval(retire, valid)
      }
    }, ['claude'])
  }
  const unsubscribe = store.onSettingsChanged?.((_updates, settings) => {
    const next = claudeLaunchSettingsSkipPermissionGuard(settings)
    if (next === skips) {
      return
    }
    skips = next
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
