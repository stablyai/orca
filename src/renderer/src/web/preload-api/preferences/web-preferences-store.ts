import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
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
import * as prefNorm from './web-preference-normalization'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { followHostVoiceSettings } from '../agents/web-speech-api'
import {
  requireActiveEnvironmentOrNull,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'
import { zcodePlanSiteOwner, settingsForZcodePlanSiteOwner } from './web-zcode-plan-site'
import * as cardPreferences from '../workspaces/web-worktree-card-style-sync'
import { seedBrowserCohortDefaults } from './web-defaults-cohort'
import { republishWebKeybindingsForSettings } from '../keybindings/web-keybindings-api'
import { SETTINGS_STORAGE_KEY, UI_STORAGE_KEY, readJson, writeJson } from '../web-storage'

let skillsPageOwner: string | null = null
// Never stored: browser tabs share storage but can be paired with different computers.
let hostMostUsed: { owner: string | null; settings: Partial<GlobalSettings> } | null = null

export type WebSettingsApi = NonNullable<PreloadApi['settings']>

export function getStoredSettings(): GlobalSettings {
  webRuntimeState.activeEnvironment ??= readStoredWebRuntimeEnvironment()
  const defaults = { ...getDefaultSettings('~'), artifactSharingEnabled: false } // Host grants it.
  const rawStoredSettings = window.localStorage.getItem(SETTINGS_STORAGE_KEY)
  const hasStoredSettings = prefNorm.isStoredSettingsObject(rawStoredSettings)
  const stored = readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {})
  const migratedStored = prefNorm.migrateStoredWebSettings(stored)
  if (typeof migratedStored.terminalEqualizeSplitsNoticePending !== 'boolean') {
    migratedStored.terminalEqualizeSplitsNoticePending =
      hasStoredSettings && stored.terminalEqualizeSplits === undefined
  }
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
      stored.terminalEqualizeSplitsNoticePending !==
        migratedStored.terminalEqualizeSplitsNoticePending ||
      stored.nativeChatComposerDetails !== migratedStored.nativeChatComposerDetails ||
      stored.nativeChatMarkNewMessages !== migratedStored.nativeChatMarkNewMessages ||
      prefNorm.needsChatUiChoiceCarry(stored) ||
      stored.uiLanguagePortugueseMigrationApplied !== true)
  ) {
    try {
      writeJson(SETTINGS_STORAGE_KEY, prefNorm.retainOriginalWebChatSetting(migratedStored, stored))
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
  const settings = prefNorm.mergeSettings(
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
  const durable = prefNorm.retainOriginalWebChatSetting(settings, stored)
  delete durable.nativeChatAutoContinueAfterUsageLimit
  delete durable.skillsPageAvailable
  delete durable.nativeChatPickerMostUsed
  delete durable.nativeChatPickerMostUsedCount
  if (explicitActiveRuntimeEnvironmentId !== undefined) {
    durable.activeRuntimeEnvironmentId = explicitActiveRuntimeEnvironmentId
  } else if (Object.hasOwn(stored, 'activeRuntimeEnvironmentId')) {
    durable.activeRuntimeEnvironmentId = stored.activeRuntimeEnvironmentId ?? null
  } else {
    delete durable.activeRuntimeEnvironmentId
  }
  writeJson(SETTINGS_STORAGE_KEY, durable)
  republishWebKeybindingsForSettings(durable)
}

function settleRuntimeSettings(patch: Partial<GlobalSettings>): GlobalSettings {
  const next = prefNorm.mergeSettings(getStoredSettings(), patch)
  writeStoredSettings(next)
  return next
}

/** The only host settings a browser copies from settings.get and settings.update; it keeps its own for the rest. */
function hostSettingsKeptByBrowser(
  host: HostSettingsReply,
  environmentId: string,
  environmentStillActive: boolean,
  pairingStillActive: boolean
): Partial<GlobalSettings> {
  return {
    ...cardPreferences.read(host, environmentId, environmentStillActive),
    ...(typeof host.minimaxGroupId === 'string' ? { minimaxGroupId: host.minimaxGroupId } : {}),
    ...(typeof host.minimaxUsageModels === 'string'
      ? { minimaxUsageModels: host.minimaxUsageModels }
      : {}),
    ...(host.minimaxEndpoint === 'overseas' || host.minimaxEndpoint === 'cn'
      ? { minimaxEndpoint: host.minimaxEndpoint }
      : {}),
    ...(Array.isArray(host.prBotAuthorOverrides)
      ? { prBotAuthorOverrides: normalizePRBotAuthorOverrides(host.prBotAuthorOverrides) }
      : {}),
    ...prefNorm.runtimeChatPermissionSetting(host),
    ...(pairingStillActive ? prefNorm.runtimeWorkspaceDirectorySettings(host) : {}),
    // Read-only host capability; a host without a sharing service omits it, which must not keep a stale local grant.
    artifactSharingEnabled: host.artifactSharingEnabled === true,
    agentSkillSharingEnabled: host.agentSkillSharingEnabled === true
  }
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
    const result = await callRuntimeResult('settings.get', undefined, 15_000)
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
    if (zcodePlanSiteOwner(currentEnvironment) === requestedSiteOwner) {
      hostMostUsed = {
        owner: requestedSiteOwner,
        settings: prefNorm.hostChatPickerMostUsedSettings(result.settings)
      }
      // Older hosts predate the rollout and retain access.
      skillsPageOwner = result.settings.skillsPageAvailable !== false ? requestedSiteOwner : null
      webRuntimeState.zcodePlanSiteRuntimeOwner = requestedSiteOwner
      const site = result.settings.zcodePlanSite
      webRuntimeState.zcodePlanSiteRuntimeValue =
        site === 'zai' || site === 'bigmodel' ? site : null
    }
    Object.assign(
      runtimeSettings,
      hostSettingsKeptByBrowser(
        result.settings,
        requestedEnvironment.id,
        currentEnvironment?.id === requestedEnvironment.id,
        prefNorm.isSameRuntimeEnvironment(currentEnvironment, requestedEnvironment)
      )
    )
    chatSettings.publish(requestedEnvironment, result.settings)
    return settingsForActiveVisibilityOwner(settleRuntimeSettings(runtimeSettings))
  } catch {
    // Why: unpaired/offline web clients keep a local settings fallback.
    return settingsForActiveVisibilityOwner(getStoredSettings())
  }
}

export function settingsForActiveVisibilityOwner(settings: GlobalSettings): GlobalSettings {
  const environment = requireActiveEnvironmentOrNull()
  const ownedSettings = chatSettings.project(settingsForZcodePlanSiteOwner(settings, environment))
  ownedSettings.skillsPageAvailable =
    skillsPageOwner !== null && zcodePlanSiteOwner(environment) === skillsPageOwner
  // Off until this computer answers.
  Object.assign(
    ownedSettings,
    hostMostUsed !== null && zcodePlanSiteOwner(environment) === hostMostUsed.owner
      ? hostMostUsed.settings
      : prefNorm.hostChatPickerMostUsedSettings({})
  )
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
    const workspaceDirUpdates = prefNorm.runtimeWorkspaceDirectorySettingUpdates(updates)
    const hasWorkspaceDirUpdates = Object.keys(workspaceDirUpdates).length > 0
    const mostUsedUpdates = prefNorm.runtimeChatPickerMostUsedSettings(updates)
    const hasMostUsedUpdates = Object.keys(mostUsedUpdates).length > 0
    Object.assign(
      runtimeUpdates,
      workspaceDirUpdates,
      mostUsedUpdates,
      await chatSettings.updates(updates, requestedEnvironment)
    )
    if (Object.keys(runtimeUpdates).length > 0) {
      try {
        // Host-gated settings are written only to the host whose support was checked.
        const result =
          hasWorkspaceDirUpdates ||
          typeof runtimeUpdates.nativeChatAutoContinueAfterUsageLimit === 'boolean' ||
          typeof runtimeUpdates.worktreeCardDetailsRow === 'boolean' ||
          typeof runtimeUpdates.experimentalWorktreeCardV2 === 'boolean'
            ? await chatSettings.call(requestedEnvironment, 'settings.update', runtimeUpdates)
            : await callRuntimeResult('settings.update', runtimeUpdates, 15_000)
        chatSettings.publish(requestedEnvironment, result.settings)
        const sameEnvironment = prefNorm.isSameRuntimeEnvironment(
          requireActiveEnvironmentOrNull(),
          requestedEnvironment
        )
        const updatedVisibilityDefaults = normalizeWorktreeVisibilityDefaults(
          result.settings.worktreeVisibilityDefaults
        )
        if (sameEnvironment && updatedVisibilityDefaults) {
          webRuntimeState.worktreeVisibilityDefaultsRuntimeEnvironmentId = requestedEnvironment.id
          webRuntimeState.worktreeVisibilityDefaultsRuntimeValue = updatedVisibilityDefaults
        }
        if (sameEnvironment && typeof result.settings.nativeChatPickerMostUsed === 'boolean') {
          hostMostUsed = {
            owner: zcodePlanSiteOwner(requestedEnvironment),
            settings: prefNorm.hostChatPickerMostUsedSettings(result.settings)
          }
        }
        const kept = hostSettingsKeptByBrowser(
          result.settings,
          requestedEnvironment.id,
          sameEnvironment,
          sameEnvironment
        )
        // Fallbacks for keys an older host omits belong to settings.get; tabs on other hosts share this record.
        return settleRuntimeSettings(
          Object.fromEntries(
            Object.entries(kept).filter(([key]) => Object.hasOwn(result.settings, key))
          )
        )
      } catch (error) {
        if (
          visibilityDefaults ||
          hasWorkspaceDirUpdates ||
          hasMostUsedUpdates ||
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
    const result = await callRuntimeResult('settings.updatePRBotAuthorOverride', args, 15_000)
    return settleRuntimeSettings({
      prBotAuthorOverrides: normalizePRBotAuthorOverrides(result.settings.prBotAuthorOverrides)
    })
  }
  const local = getStoredSettings()
  const next = prefNorm.mergeSettings(local, {
    prBotAuthorOverrides: applyPRBotAuthorOverride(
      local.prBotAuthorOverrides,
      args.author,
      args.isBot
    )
  })
  writeStoredSettings(next)
  return next
}
