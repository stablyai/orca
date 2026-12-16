import type { PreloadApi } from '../../../../../preload/api-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { legacyMatchTerminalSidebarWrite } from '../../../../../shared/plugins/appearance/plugin-theme-settings'
import {
  computerAwakeSettingsForMode,
  normalizeComputerAwakeMode
} from '../../../../../shared/app-lifecycle/computer-awake-mode'
import { normalizeTerminalCursorStyleDefault } from '../../../../../shared/terminal/appearance/terminal-cursor-style-settings'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
import {
  isPerfNoticeOff,
  withPerfNoticeOff
} from '../../../../../shared/perf-notices/perf-notice-settings'
import { mergeSettings, stripRetiredWebChatSettings } from './web-preference-normalization'
import {
  getRuntimeBackedStoredSettings,
  getStoredSettings,
  settingsForActiveVisibilityOwner,
  syncRuntimeBackedSettings,
  updateRuntimePRBotAuthorOverride,
  writeStoredSettings,
  type WebSettingsApi
} from './web-preferences-store'

import {
  requireActiveEnvironmentOrNull,
  resolveEnvironment,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'
import { noopUnsubscribe, readJson, SETTINGS_STORAGE_KEY, writeJson } from '../web-storage'

export function createWebSettingsApi(): Pick<Partial<PreloadApi>, 'agentAwake'> & {
  settings: Partial<WebSettingsApi>
} {
  const settingsListeners = new Set<(updates: Partial<GlobalSettings>) => void>()
  const notifySettingsListeners = (updates: Partial<GlobalSettings>): void => {
    for (const listener of settingsListeners) {
      listener(updates)
    }
  }
  return {
    settings: {
      get: async () => {
        const next = await getRuntimeBackedStoredSettings()
        notifySettingsListeners({
          terminalShortcutPolicy: next.terminalShortcutPolicy,
          voice: next.voice
        })
        return next
      },
      // Why: localStorage-backed settings are synchronous, so the pre-hydration kill-switch read works the same as desktop.
      getSync: () => settingsForActiveVisibilityOwner(getStoredSettings()),
      setPerfNoticeOff: async ({ id, off }) => {
        const stored = readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {})
        if (isPerfNoticeOff(stored, id) !== off) {
          const updates = { perfNoticesOff: withPerfNoticeOff(stored, id, off) }
          writeJson(SETTINGS_STORAGE_KEY, { ...stored, ...updates })
          notifySettingsListeners(updates)
        }
      },
      set: async (updates) => {
        const sanitizedUpdates = stripRetiredWebChatSettings(updates)
        const runtimeEnvironment = requireActiveEnvironmentOrNull()
        delete sanitizedUpdates.activeRuntimeEnvironmentId
        if (
          'worktreeVisibilityDefaults' in sanitizedUpdates &&
          runtimeEnvironment &&
          runtimeEnvironment.id !== webRuntimeState.worktreeVisibilityDefaultsRuntimeEnvironmentId
        ) {
          delete sanitizedUpdates.worktreeVisibilityDefaults
        }
        // Why: a host older than v2 can't store it and keeps drawing v1, so the choice can't stick.
        if (
          runtimeEnvironment &&
          runtimeEnvironment.id !== webRuntimeState.worktreeCardV2RuntimeEnvironmentId
        ) {
          delete sanitizedUpdates.experimentalWorktreeCardV2
        }
        if ('worktreeVisibilityDefaults' in sanitizedUpdates) {
          sanitizedUpdates.worktreeVisibilityDefaults = {
            ...settingsForActiveVisibilityOwner(getStoredSettings()).worktreeVisibilityDefaults,
            ...sanitizedUpdates.worktreeVisibilityDefaults
          }
        }
        if ('computerAwakeMode' in sanitizedUpdates) {
          Object.assign(
            sanitizedUpdates,
            computerAwakeSettingsForMode(
              normalizeComputerAwakeMode(
                sanitizedUpdates.computerAwakeMode,
                sanitizedUpdates.keepComputerAwakeWhileAgentsRun
              )
            )
          )
        } else if ('keepComputerAwakeWhileAgentsRun' in sanitizedUpdates) {
          Object.assign(
            sanitizedUpdates,
            computerAwakeSettingsForMode(
              sanitizedUpdates.keepComputerAwakeWhileAgentsRun ? 'auto' : 'off'
            )
          )
        }
        if ('autoRenameBranchFromWorkDefaultedOn' in sanitizedUpdates) {
          sanitizedUpdates.autoRenameBranchFromWorkDefaultedOn = true
        }
        if ('terminalCursorStyle' in sanitizedUpdates) {
          Object.assign(
            sanitizedUpdates,
            normalizeTerminalCursorStyleDefault(
              { terminalCursorStyle: sanitizedUpdates.terminalCursorStyle },
              { preserveExplicitValue: true }
            )
          )
        }
        if ('defaultWorktreeHostId' in sanitizedUpdates) {
          sanitizedUpdates.defaultWorktreeHostId = normalizeDefaultWorktreeHostId(
            sanitizedUpdates.defaultWorktreeHostId
          )
        }
        const stored = getStoredSettings()
        Object.assign(sanitizedUpdates, legacyMatchTerminalSidebarWrite(stored, sanitizedUpdates))
        const localUpdates = { ...sanitizedUpdates }
        delete localUpdates.nativeChatAutoContinueAfterUsageLimit
        if (runtimeEnvironment) {
          delete localUpdates.worktreeVisibilityDefaults
          delete localUpdates.workspaceDir
          delete localUpdates.nestWorkspaces
        }
        const next = mergeSettings(stored, localUpdates, {
          preserveAutoRenameBranchFromWorkUpdate: 'autoRenameBranchFromWork' in sanitizedUpdates
        })
        writeStoredSettings(next)
        const localShortcutUpdates: Partial<GlobalSettings> = {}
        if ('terminalShortcutPolicy' in localUpdates) {
          localShortcutUpdates.terminalShortcutPolicy = next.terminalShortcutPolicy
        }
        if ('voice' in localUpdates) {
          localShortcutUpdates.voice = next.voice
        }
        if (Object.keys(localShortcutUpdates).length > 0) {
          notifySettingsListeners(localShortcutUpdates)
        }
        const synced = settingsForActiveVisibilityOwner(
          await syncRuntimeBackedSettings(sanitizedUpdates)
        )
        if (synced.terminalShortcutPolicy !== next.terminalShortcutPolicy) {
          notifySettingsListeners({ terminalShortcutPolicy: synced.terminalShortcutPolicy })
        }
        return synced
      },
      setActiveRuntimeEnvironmentPreference: async ({ environmentId }) => {
        const requestedEnvironmentId = environmentId?.trim() || null
        const activeRuntimeEnvironmentId = requestedEnvironmentId
          ? resolveEnvironment(requestedEnvironmentId).id
          : null
        const next = mergeSettings(getStoredSettings(), {
          activeRuntimeEnvironmentId
        })
        writeStoredSettings(next, activeRuntimeEnvironmentId)
        return next
      },
      updatePRBotAuthorOverride: (args) => updateRuntimePRBotAuthorOverride(args),
      listFonts: () => Promise.resolve([]),
      onChanged: (listener) => {
        settingsListeners.add(listener)
        return () => settingsListeners.delete(listener)
      }
    },
    agentAwake: {
      getStatus: async () => {
        const settings = getStoredSettings()
        return {
          mode: normalizeComputerAwakeMode(
            settings.computerAwakeMode,
            settings.keepComputerAwakeWhileAgentsRun
          ),
          active: false
        }
      },
      onChanged: () => noopUnsubscribe
    }
  }
}
