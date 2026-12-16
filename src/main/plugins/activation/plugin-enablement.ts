import {
  normalizePluginConsents,
  normalizePluginIdList
} from '../../../shared/plugins/approval/plugin-consent-state'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../plugin-service'
import type { PluginConsentRequest } from '../../../shared/plugins/approval/plugin-consent-request'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { verifyDeclarativePluginContent } from '../artifacts/plugin-declarative-content-integrity'
import { isRequiredTeamPluginInstall } from '../installation/plugin-team-install-policy'

// Desktop and headless writes share qualified-key consent; capability or worker-tier expansion requires reapproval.

/** Approval records current reviewed identity; declining disables future consent prompts. */
export async function applyPluginConsent(input: {
  store: Store
  pluginService: PluginService
  pluginKey: PluginConsentRequest['pluginKey']
  reviewedFingerprint: PluginConsentRequest['reviewedFingerprint']
  decision: PluginConsentRequest['decision']
  autoUpdateStillAllowed?: () => boolean
  teamRequirementStillApplies?: () => boolean
}): Promise<void> {
  const { store, pluginService, pluginKey } = input
  const plugin = pluginService.findValidPlugin(pluginKey)
  if (!plugin) {
    throw new Error(`cannot record consent for unknown plugin ${pluginKey}`)
  }
  // Same-key installs may change while the dialog is open; bind consent to the reviewed fingerprint.
  if (input.decision === 'approve' && plugin.consentFingerprint !== input.reviewedFingerprint) {
    throw new Error(`plugin ${pluginKey} changed since its permissions were reviewed`)
  }
  if (input.decision === 'approve') {
    // Why: IPC and serve callers can bypass the renderer dialog, so main must
    // prove every declarative byte is still reviewable before enabling it.
    await verifyDeclarativePluginContent(plugin)
  }
  if (input.autoUpdateStillAllowed?.() === false) {
    throw new Error('automatic updates were turned off')
  }
  if (input.teamRequirementStillApplies?.() === false) {
    return
  }
  const settings = store.getSettings()
  const disabled = new Set(normalizePluginIdList(settings.disabledPlugins))
  const consents = normalizePluginConsents(settings.pluginConsents)
  if (input.decision === 'approve') {
    consents[pluginKey] = plugin.consentFingerprint
    if (!input.teamRequirementStillApplies && !input.autoUpdateStillAllowed) {
      disabled.delete(pluginKey)
    }
  } else {
    disabled.add(pluginKey)
  }
  // Why every window, the clicking one too: its store never applied this write itself, and
  // theme resolution reads `disabledPlugins` from it.
  store.updateSettings(
    { disabledPlugins: [...disabled], pluginConsents: consents },
    { notifyListeners: true }
  )
  await pluginService.reconcileActivationState()
}

export type RevokedPluginConsent = {
  reconcile: () => Promise<void>
  restore: (prior: PluginLockEntry) => boolean
}

/** Revoke inside the install queue and reconcile outside it to avoid deadlocking an uninstall. */
export function revokePluginConsent(input: {
  store: Pick<Store, 'getSettings' | 'updateSettings'>
  pluginService: Pick<PluginService, 'findValidPlugin' | 'reconcileActivationState'> | null
  pluginKey: string
}): RevokedPluginConsent | null {
  const { store, pluginService, pluginKey } = input
  // Why throw: an install that cannot drop the old approval must not publish.
  if (!pluginService) {
    throw new Error('plugin service is not running')
  }
  const settings = store.getSettings()
  const consents = normalizePluginConsents(settings.pluginConsents)
  const approval = consents[pluginKey]
  if (!approval) {
    return null
  }
  const wasDisabled = normalizePluginIdList(settings.disabledPlugins).includes(pluginKey)
  delete consents[pluginKey]
  store.updateSettings({ pluginConsents: consents }, { notifyListeners: true })
  return {
    reconcile: () => pluginService.reconcileActivationState(),
    restore: (prior) => {
      const current = store.getSettings()
      const plugin = pluginService.findValidPlugin(pluginKey)
      // Consent writes replace the map, including a new decision that leaves this key absent.
      if (
        current.pluginConsents !== consents ||
        normalizePluginIdList(current.disabledPlugins).includes(pluginKey) !== wasDisabled ||
        pluginKey in consents ||
        prior.pluginKey !== pluginKey ||
        prior.consentFingerprint !== approval ||
        !plugin ||
        plugin.isDev ||
        plugin.contentHash !== prior.contentHash ||
        plugin.consentFingerprint !== approval
      ) {
        return false
      }
      store.updateSettings(
        { pluginConsents: { ...consents, [pluginKey]: approval } },
        { notifyListeners: true }
      )
      return true
    }
  }
}

/** Enabling cannot bypass missing/stale consent. */
export async function applyPluginEnablement(input: {
  store: Store
  pluginService: PluginService
  pluginKey: string
  enabled: boolean
}): Promise<void> {
  const { store, pluginService, pluginKey, enabled } = input
  const plugin = pluginService.findValidPlugin(pluginKey)
  if (!plugin) {
    throw new Error(`cannot change enablement for unknown plugin ${pluginKey}`)
  }
  const required = isRequiredTeamPluginInstall(plugin.teamPolicyInstall)
  if (!enabled && required) {
    throw new Error('This plugin is required by your team.')
  }
  if (enabled && required && pluginService.activationState(plugin) === 'approved') {
    if (
      pluginService.workerState(pluginKey).state === 'errored' ||
      pluginService.activationError(pluginKey)
    ) {
      await pluginService.deactivatePlugin(pluginKey)
      await pluginService.reconcileActivationState()
    }
    return
  }
  const settings = store.getSettings()
  const disabled = new Set(normalizePluginIdList(settings.disabledPlugins))
  if (enabled) {
    disabled.delete(pluginKey)
  } else {
    disabled.add(pluginKey)
  }
  store.updateSettings({ disabledPlugins: [...disabled] }, { notifyListeners: true })
  await pluginService.reconcileActivationState()
}
