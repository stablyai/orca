import * as chatSettings from './web-native-chat-settings'
import type { PreloadApi } from '../../../../../preload/api-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { normalizeWorktreeVisibilityDefaults } from '../../../../../shared/worktree/visibility/external-worktree-visibility'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { osc52ClipboardDefaultOnOverridesPersistedOff } from '../../../../../shared/terminal/clipboard/osc52-clipboard-settings'
import {
  applyPRBotAuthorOverride,
  normalizePRBotAuthorOverrides
} from '../../../../../shared/source-control/review-comments/pr-bot-author-overrides'
import { readStoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import {
  mergeSettings,
  stripBrowserLocalRuntimeSettings,
  migrateStoredWebSettings,
  needsChatUiChoiceCarry,
  retainOriginalWebChatSetting,
  runtimeChatPermissionSetting
} from './web-preference-normalization'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { followHostVoiceSettings } from '../agents/web-speech-api'
import {
  requireActiveEnvironmentOrNull,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'
import { zcodePlanSiteOwner, settingsForZcodePlanSiteOwner } from './web-zcode-plan-site'
import * as cardPreferences from '../workspaces/web-worktree-card-style-sync'
import { seedBrowserCohortDefaults } from './web-defaults-cohort'
import { SETTINGS_STORAGE_KEY, UI_STORAGE_KEY, readJson, writeJson } from '../web-storage'

export type WebSettingsApi = NonNullable<PreloadApi['settings']>
type SettingsResult = { settings: Partial<GlobalSettings> }

function isStoredSettingsObject(raw: string | null): boolean {
  if (!raw) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
  } catch {
    return false
  }
}

export function getStoredSettings(): GlobalSettings {
  webRuntimeState.activeEnvironment ??= readStoredWebRuntimeEnvironment()
  const defaults = { ...getDefaultSettings('~'), artifactSharingEnabled: false } // Host grants it.
  const rawStoredSettings = window.localStorage.getItem(SETTINGS_STORAGE_KEY)
  const hasStoredSettings = isStoredSettingsObject(rawStoredSettings)
  const stored = readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {})
  const migratedStored = migrateStoredWebSettings(stored)
  seedBrowserCohortDefaults(migratedStored, rawStoredSettings)
  delete migratedStored.nativeChatAutoContinueAfterUsageLimit
  if (
    hasStoredSettings &&
    (stored.autoRenameBranchFromWork !== migratedStored.autoRenameBranchFromWork ||
      stored.autoRenameBranchFromWorkDefaultedOn !==
        migratedStored.autoRenameBranchFromWorkDefaultedOn ||
      stored.terminalCursorStyle !== migratedStored.terminalCursorStyle ||
      stored.terminalCursorStyleDefaultedToBlock !==
        migratedStored.terminalCursorStyleDefaultedToBlock ||
      // Keep this explicit migration check even though terminalCustomThemes identity currently forces the branch.
      stored.terminalAllowOsc52Clipboard !== migratedStored.terminalAllowOsc52Clipboard ||
      stored.terminalAllowOsc52ClipboardDefaultedOnForAllUsers !==
        migratedStored.terminalAllowOsc52ClipboardDefaultedOnForAllUsers ||
      stored.terminalCustomThemes !== migratedStored.terminalCustomThemes ||
      stored.terminalColorOverridesSplit !== migratedStored.terminalColorOverridesSplit ||
      stored.uiLanguage !== migratedStored.uiLanguage ||
      stored.pluginAppThemeLight !== migratedStored.pluginAppThemeLight ||
      stored.pluginAppThemeDark !== migratedStored.pluginAppThemeDark ||
      stored.experimentalAppRail !== migratedStored.experimentalAppRail ||
      stored.experimentalActivityCenter !== migratedStored.experimentalActivityCenter ||
      stored.showMobileButton !== migratedStored.showMobileButton ||
      stored.experimentalWorktreeCardV2 !== migratedStored.experimentalWorktreeCardV2 ||
      stored.worktreeCardStyleInSettings !== migratedStored.worktreeCardStyleInSettings ||
      stored.nativeChatComposerDetails !== migratedStored.nativeChatComposerDetails ||
      needsChatUiChoiceCarry(stored) ||
      stored.uiLanguagePortugueseMigrationApplied !== true)
  ) {
    try {
      writeJson(SETTINGS_STORAGE_KEY, retainOriginalWebChatSetting(migratedStored, stored))
      if (osc52ClipboardDefaultOnOverridesPersistedOff(stored)) {
        // readLocalWebUIState calls getStoredSettings; raw merge avoids recursive migration writes.
        writeJson(UI_STORAGE_KEY, {
          ...readJson<Partial<PersistedUIState>>(UI_STORAGE_KEY, {}),
          osc52ClipboardDefaultOnNoticePending: true
        })
      }
    } catch {
      // Why: startup reads settings while building window.api, so a full or denied
      // localStorage must not stop the web client. The next settings read retries it.
    }
  }
  const settings = mergeSettings(
    {
      ...defaults,
      activeRuntimeEnvironmentId: null
    },
    migratedStored
  )
  delete settings.nativeChatAutoContinueAfterUsageLimit
  delete settings.zcodePlanSite
  settings.floatingTerminalEnabled = false // A browser tab cannot host it, whatever was stored (#40268).
  return settings
}

export function writeStoredSettings(
  settings: GlobalSettings,
  explicitActiveRuntimeEnvironmentId?: string | null
): void {
  const stored = readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {})
  const durable = retainOriginalWebChatSetting(settings, stored)
  delete durable.nativeChatAutoContinueAfterUsageLimit
  if (explicitActiveRuntimeEnvironmentId !== undefined) {
    durable.activeRuntimeEnvironmentId = explicitActiveRuntimeEnvironmentId
  } else {
    if (Object.hasOwn(stored, 'activeRuntimeEnvironmentId')) {
      durable.activeRuntimeEnvironmentId = stored.activeRuntimeEnvironmentId ?? null
    } else {
      delete durable.activeRuntimeEnvironmentId
    }
  }
  writeJson(SETTINGS_STORAGE_KEY, durable)
}

function settleRuntimeSettings(patch: Partial<GlobalSettings>): GlobalSettings {
  const next = mergeSettings(getStoredSettings(), patch)
  writeStoredSettings(next)
  return next
}

export async function getRuntimeBackedStoredSettings(): Promise<GlobalSettings> {
  const local = getStoredSettings()
  const requestedEnvironment = requireActiveEnvironmentOrNull()
  const requestedSiteOwner = zcodePlanSiteOwner(requestedEnvironment)
  if (!requestedEnvironment) {
    return settingsForActiveVisibilityOwner(local)
  }
  try {
    // A reply after the host changed still merges; publish keeps consent to the pairing that answered.
    const result = await callRuntimeResult<SettingsResult>('settings.get', undefined, 15_000)
    const runtimeSettings = followHostVoiceSettings(local, result.settings)
    const currentEnvironment = requireActiveEnvironmentOrNull()
    if (currentEnvironment?.id === requestedEnvironment.id) {
      const visibilityDefaults = normalizeWorktreeVisibilityDefaults(
        result.settings.worktreeVisibilityDefaults
      )
      webRuntimeState.worktreeVisibilityDefaultsRuntimeEnvironmentId = visibilityDefaults
        ? requestedEnvironment.id
        : null
      webRuntimeState.worktreeVisibilityDefaultsRuntimeValue = visibilityDefaults ?? null
    }
    Object.assign(
      runtimeSettings,
      cardPreferences.read(
        result.settings,
        requestedEnvironment.id,
        currentEnvironment?.id === requestedEnvironment.id
      )
    )
    if (typeof result.settings.minimaxGroupId === 'string') {
      runtimeSettings.minimaxGroupId = result.settings.minimaxGroupId
    }
    if (typeof result.settings.minimaxUsageModels === 'string') {
      runtimeSettings.minimaxUsageModels = result.settings.minimaxUsageModels
    }
    if (zcodePlanSiteOwner(currentEnvironment) === requestedSiteOwner) {
      webRuntimeState.zcodePlanSiteRuntimeOwner = requestedSiteOwner
      const site = result.settings.zcodePlanSite
      webRuntimeState.zcodePlanSiteRuntimeValue =
        site === 'zai' || site === 'bigmodel' ? site : null
    }
    if (
      result.settings.minimaxEndpoint === 'overseas' ||
      result.settings.minimaxEndpoint === 'cn'
    ) {
      runtimeSettings.minimaxEndpoint = result.settings.minimaxEndpoint
    }
    if (Array.isArray(result.settings.prBotAuthorOverrides)) {
      runtimeSettings.prBotAuthorOverrides = normalizePRBotAuthorOverrides(
        result.settings.prBotAuthorOverrides
      )
    }
    Object.assign(runtimeSettings, runtimeChatPermissionSetting(result.settings))
    chatSettings.publish(requestedEnvironment, result.settings)
    // Read-only host capability; a host without a sharing service omits it, which must not keep a stale local grant.
    runtimeSettings.artifactSharingEnabled = result.settings.artifactSharingEnabled === true
    runtimeSettings.agentSkillSharingEnabled = result.settings.agentSkillSharingEnabled === true
    return settingsForActiveVisibilityOwner(settleRuntimeSettings(runtimeSettings))
  } catch {
    // Why: unpaired/offline web clients keep a local settings fallback.
    return settingsForActiveVisibilityOwner(getStoredSettings())
  }
}

export function settingsForActiveVisibilityOwner(settings: GlobalSettings): GlobalSettings {
  const environment = requireActiveEnvironmentOrNull()
  const ownedSettings = chatSettings.project(settingsForZcodePlanSiteOwner(settings, environment))
  if (!environment) {
    return ownedSettings
  }
  if (
    environment.id === webRuntimeState.worktreeVisibilityDefaultsRuntimeEnvironmentId &&
    webRuntimeState.worktreeVisibilityDefaultsRuntimeValue
  ) {
    return {
      ...ownedSettings,
      worktreeVisibilityDefaults: webRuntimeState.worktreeVisibilityDefaultsRuntimeValue
    }
  }
  const { worktreeVisibilityDefaults: _unsupported, ...supportedSettings } = ownedSettings
  return supportedSettings as GlobalSettings
}

export async function syncRuntimeBackedSettings(
  updates: Partial<GlobalSettings>
): Promise<GlobalSettings> {
  const requestedEnvironment = requireActiveEnvironmentOrNull()
  if (requestedEnvironment) {
    const runtimeUpdates: Partial<GlobalSettings> = {}
    const visibilityDefaults = normalizeWorktreeVisibilityDefaults(
      updates.worktreeVisibilityDefaults
    )
    if (visibilityDefaults) {
      runtimeUpdates.worktreeVisibilityDefaults = visibilityDefaults
    }
    Object.assign(runtimeUpdates, cardPreferences.updates(updates, requestedEnvironment.id))
    if (typeof updates.jiraIntegrationVisible === 'boolean') {
      runtimeUpdates.jiraIntegrationVisible = updates.jiraIntegrationVisible
    }
    if (typeof updates.linearIntegrationVisible === 'boolean') {
      runtimeUpdates.linearIntegrationVisible = updates.linearIntegrationVisible
    }
    if (typeof updates.minimaxGroupId === 'string') {
      runtimeUpdates.minimaxGroupId = updates.minimaxGroupId
    }
    if (typeof updates.minimaxUsageModels === 'string') {
      runtimeUpdates.minimaxUsageModels = updates.minimaxUsageModels
    }
    if (updates.minimaxEndpoint === 'overseas' || updates.minimaxEndpoint === 'cn') {
      runtimeUpdates.minimaxEndpoint = updates.minimaxEndpoint
    }
    if (Array.isArray(updates.prBotAuthorOverrides)) {
      runtimeUpdates.prBotAuthorOverrides = normalizePRBotAuthorOverrides(
        updates.prBotAuthorOverrides
      )
    }
    Object.assign(runtimeUpdates, await chatSettings.updates(updates, requestedEnvironment))
    if (Object.keys(runtimeUpdates).length > 0) {
      try {
        // Host-gated settings are written only to the host whose support was checked.
        const result =
          typeof runtimeUpdates.nativeChatAutoContinueAfterUsageLimit === 'boolean' ||
          typeof runtimeUpdates.jiraIntegrationVisible === 'boolean' ||
          typeof runtimeUpdates.linearIntegrationVisible === 'boolean' ||
          typeof runtimeUpdates.worktreeCardDetailsRow === 'boolean' ||
          typeof runtimeUpdates.experimentalWorktreeCardV2 === 'boolean'
            ? await chatSettings.call<SettingsResult>(
                requestedEnvironment,
                'settings.update',
                runtimeUpdates
              )
            : await callRuntimeResult<SettingsResult>('settings.update', runtimeUpdates, 15_000)
        chatSettings.publish(requestedEnvironment, result.settings)
        const runtimeSettings = stripBrowserLocalRuntimeSettings(result.settings)
        delete runtimeSettings.activeRuntimeEnvironmentId
        const updatedVisibilityDefaults = normalizeWorktreeVisibilityDefaults(
          runtimeSettings.worktreeVisibilityDefaults
        )
        if (
          requireActiveEnvironmentOrNull()?.id === requestedEnvironment.id &&
          updatedVisibilityDefaults
        ) {
          webRuntimeState.worktreeVisibilityDefaultsRuntimeEnvironmentId = requestedEnvironment.id
          webRuntimeState.worktreeVisibilityDefaultsRuntimeValue = updatedVisibilityDefaults
        }
        delete runtimeSettings.worktreeVisibilityDefaults
        if (requireActiveEnvironmentOrNull()?.id !== requestedEnvironment.id) {
          delete runtimeSettings.worktreeCardDetailsRow
          delete runtimeSettings.experimentalWorktreeCardV2
          delete runtimeSettings.worktreeCardStyleInSettings
          delete runtimeSettings.experimentalNewWorktreeCardStyle
        }
        return settleRuntimeSettings(runtimeSettings)
      } catch (error) {
        if (
          visibilityDefaults ||
          typeof runtimeUpdates.nativeChatAutoContinueAfterUsageLimit === 'boolean'
        ) {
          throw error
        }
        // Why: unpaired/offline web clients still need local settings persistence.
        return getStoredSettings()
      }
    }
  }
  return getStoredSettings()
}

export async function updateRuntimePRBotAuthorOverride(args: {
  author: string
  isBot: boolean
}): Promise<GlobalSettings> {
  if (requireActiveEnvironmentOrNull()) {
    // Why: don't report a successful mark the authoritative runtime failed to persist and will later overwrite.
    const result = await callRuntimeResult<{ settings: Partial<GlobalSettings> }>(
      'settings.updatePRBotAuthorOverride',
      args,
      15_000
    )
    return settleRuntimeSettings({
      prBotAuthorOverrides: normalizePRBotAuthorOverrides(result.settings.prBotAuthorOverrides)
    })
  }
  const local = getStoredSettings()
  const next = mergeSettings(local, {
    prBotAuthorOverrides: applyPRBotAuthorOverride(
      local.prBotAuthorOverrides,
      args.author,
      args.isBot
    )
  })
  writeStoredSettings(next)
  return next
}
