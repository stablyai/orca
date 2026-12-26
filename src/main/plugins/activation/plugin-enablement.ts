import { isDeepStrictEqual } from 'node:util'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { getUserPluginsDir } from '../discovery/plugin-discovery'
import { readCurrentPluginProvenance } from '../installation/plugin-install-provenance'
import { serializePluginMutation } from '../installation/plugin-mutation-queue'
import {
  normalizePluginConsents,
  normalizePluginIdList
} from '../../../shared/plugins/approval/plugin-consent-state'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../plugin-service'
import type { PluginConsentRequest } from '../../../shared/plugins/approval/plugin-consent-request'
import { verifyDeclarativePluginContent } from '../artifacts/plugin-declarative-content-integrity'
import { validatePluginMotionPresetContent } from '../artifacts/plugin-motion-preset-content-validation'
import { isRequiredTeamPluginInstall } from '../installation/plugin-team-install-policy'
import { isPluginErrored } from './plugin-activation-policy'

// Desktop and headless writes share qualified-key consent; capability or worker-tier expansion requires reapproval.

const consentRevocations = new WeakMap<Store, Map<string, number>>()

export function pluginConsentRevision(store: Store, pluginKey: string): number {
  return consentRevocations.get(store)?.get(pluginKey) ?? 0
}

type PluginConsentInput = PluginConsentRequest & {
  store: Store
  pluginService: PluginService
  teamRequirementStillApplies?: (entry: PluginLockEntry) => boolean
}

/** Approval records current reviewed identity; declining disables future consent prompts. */
export async function applyPluginConsent(input: PluginConsentInput): Promise<void> {
  const { pluginService, pluginKey } = input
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
    const motionPresets = await validatePluginMotionPresetContent(plugin.rootDir, plugin.manifest)
    if (!motionPresets.ok) {
      throw new Error(`cannot enable ${pluginKey}: ${motionPresets.error}`)
    }
  }
  const required = input.teamRequirementStillApplies
  if (required) {
    const pluginsDir = getUserPluginsDir(pluginService.options.userDataPath)
    // A repository move revokes before publishing. Never wait for the service queue inside the install queue.
    const approved = await serializePluginMutation(pluginsDir, async () => {
      const entry = await readCurrentPluginProvenance(pluginsDir, pluginKey)
      const current = pluginService.findValidPlugin(pluginKey)
      if (
        !entry ||
        !required(entry) ||
        plugin.contentHash !== entry.contentHash ||
        plugin.consentFingerprint !== entry.consentFingerprint ||
        current?.contentHash !== entry.contentHash ||
        current.consentFingerprint !== entry.consentFingerprint ||
        !isDeepStrictEqual(current.teamPolicyInstall?.source, entry.source)
      ) {
        return false
      }
      writePluginConsent(input, plugin.consentFingerprint)
      return true
    })
    if (!approved) {
      return
    }
  } else {
    writePluginConsent(input, plugin.consentFingerprint)
  }
  await pluginService.reconcileActivationState()
}

function writePluginConsent(input: PluginConsentInput, fingerprint: string): void {
  const { store, pluginKey } = input
  const settings = store.getSettings()
  const disabled = new Set(normalizePluginIdList(settings.disabledPlugins))
  const consents = normalizePluginConsents(settings.pluginConsents)
  if (input.decision === 'approve') {
    consents[pluginKey] = fingerprint
    if (!input.teamRequirementStillApplies) {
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
}

/**
 * Drops a plugin's recorded approval without disabling it, so it waits for review. Returns the
 * step that applies the drop to running plugins.
 * Why two steps: applying waits on the plugin service queue, which an uninstall holds while it
 * waits for the install queue. An install drops inside its queue and applies after leaving it.
 */
export function revokePluginConsent(input: {
  store: Store
  pluginService: PluginService | null
  pluginKey: string
}): () => Promise<void> {
  const { store, pluginService, pluginKey } = input
  // Why throw: an install that cannot drop the old approval must not publish.
  if (!pluginService) {
    throw new Error('plugin service is not running')
  }
  // A same-byte move can keep the original lock entry but still invalidates pending approvals.
  const revisions = consentRevocations.get(store) ?? new Map<string, number>()
  revisions.set(pluginKey, pluginConsentRevision(store, pluginKey) + 1)
  consentRevocations.set(store, revisions)
  const consents = normalizePluginConsents(store.getSettings().pluginConsents)
  if (!(pluginKey in consents)) {
    return async () => undefined
  }
  delete consents[pluginKey]
  store.updateSettings({ pluginConsents: consents }, { notifyListeners: true })
  return () => pluginService.reconcileActivationState()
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
  if (enabled) {
    // Why: reject the combined preset set the registry refuses instead of letting activation
    // fail later and withdraw the plugin's other valid contributions.
    const motionPresets = await validatePluginMotionPresetContent(plugin.rootDir, plugin.manifest)
    if (!motionPresets.ok) {
      throw new Error(`cannot enable ${pluginKey}: ${motionPresets.error}`)
    }
  }
  if (enabled && required && pluginService.activationState(plugin) === 'approved') {
    if (isPluginErrored(pluginService, pluginKey)) {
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
