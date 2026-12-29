import { assertCurrentGitHubSavedFilters } from '../../../../../shared/work-items/github-saved-filters'
import { onGitHubSavedFiltersChanged } from '@/lib/github-saved-filters-changed'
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
import * as savedFilters from './web-github-saved-filters-sync'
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
  let stopFilters: (() => void) | undefined
  return {
    settings: {
      get: async () => getRuntimeBackedStoredSettings(),
      // Why: localStorage-backed settings are synchronous, so the pre-hydration kill-switch read works the same as desktop.
      getSync: () => settingsForActiveVisibilityOwner(getStoredSettings()),
      setPerfNoticeOff: async ({ id, off }) => {
        const stored = readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {})
        if (isPerfNoticeOff(stored, id) !== off) {
          const updates = { perfNoticesOff: withPerfNoticeOff(stored, id, off) }
          writeJson(SETTINGS_STORAGE_KEY, { ...stored, ...updates })
          for (const listener of settingsListeners) {
            listener(updates)
          }
        }
      },
      set: async (updates) => {
        const {
          expectedGitHubSavedFilters,
          ...patch
        }: Partial<GlobalSettings> & { expectedGitHubSavedFilters?: unknown } = updates
        const sanitizedUpdates = stripRetiredWebChatSettings(patch)
        const runtimeEnvironment = requireActiveEnvironmentOrNull()
        delete sanitizedUpdates.activeRuntimeEnvironmentId
        savedFilters.assertStorable(sanitizedUpdates, runtimeEnvironment)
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
        assertCurrentGitHubSavedFilters(
          savedFilters.project(stored, runtimeEnvironment).githubSavedFilters,
          expectedGitHubSavedFilters
        )
        Object.assign(sanitizedUpdates, legacyMatchTerminalSidebarWrite(stored, sanitizedUpdates))
        const localUpdates = { ...sanitizedUpdates }
        delete localUpdates.nativeChatAutoContinueAfterUsageLimit
        if (runtimeEnvironment) {
          delete localUpdates.worktreeVisibilityDefaults
          delete localUpdates.workspaceDir
          delete localUpdates.nestWorkspaces
        }
        // The host owns the list, so a rejected write must not look saved here.
        if (savedFilters.hostStoresFilters(runtimeEnvironment)) {
          delete localUpdates.githubSavedFilters
        }
        const next = mergeSettings(stored, localUpdates, {
          preserveAutoRenameBranchFromWorkUpdate: 'autoRenameBranchFromWork' in sanitizedUpdates
        })
        writeStoredSettings(next)
        return settingsForActiveVisibilityOwner(await syncRuntimeBackedSettings(sanitizedUpdates))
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
        return settingsForActiveVisibilityOwner(next)
      },
      updatePRBotAuthorOverride: async (args) =>
        savedFilters.project(
          await updateRuntimePRBotAuthorOverride(args),
          requireActiveEnvironmentOrNull()
        ),
      listFonts: () => Promise.resolve([]),
      onChanged: (listener) => {
        settingsListeners.add(listener)
        stopFilters ??= onGitHubSavedFiltersChanged((environmentId) => {
          void savedFilters
            .refresh(environmentId)
            .then((patch) => {
              if (patch) {
                for (const notify of settingsListeners) {
                  notify(patch)
                }
              }
            })
            .catch(() => {
              // Keep the last list until the next event or settings read.
            })
        })
        return () => {
          settingsListeners.delete(listener)
          if (!settingsListeners.size) {
            stopFilters?.()
            stopFilters = undefined
          }
        }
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
      needsScreenOn: async () => false,
      onChanged: () => noopUnsubscribe
    }
  }
}
