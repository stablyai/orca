import { inactiveFloatingWorkspaceActionIds } from '../../../../../shared/settings/floating-workspace-cohort'
import type { PreloadApi } from '../../../../../preload/api-types'
import {
  findKeybindingConflicts,
  formatKeybindingWriteConflict
} from '../../../../../shared/keybindings/formatting'
import {
  getKeybindingPlatform,
  isKeybindingActionId,
  getLegacySearchBindings
} from '../../../../../shared/keybindings/definitions'
import {
  getKeybindingResetBindings,
  keybindingConflictBlocksSave,
  omitRivalKeybindingOverrides,
  resolveKeybindingOverrides,
  resolveStoredKeybindingOverrides
} from '../../../../../shared/keybindings/profile-defaults'
import { normalizeKeybindingArrayForAction } from '../../../../../shared/keybindings/normalization'
import type {
  KeybindingActionId,
  KeybindingFileDiagnostic,
  KeybindingFileSnapshot,
  KeybindingOverrides,
  KeybindingPlatform
} from '../../../../../shared/keybindings/types'
import {
  normalizeStoredWebOverrides,
  normalizeWebPlatformOverrides,
  removeConflictingWebOverrides
} from './web-keybinding-normalization'
import type { WebKeybindingDocument } from './web-keybinding-normalization'
import {
  GITHUB_CACHE_STORAGE_KEY,
  KEYBINDINGS_STORAGE_KEY,
  NON_MAC_SEARCH_DEFAULTS_STORAGE_KEY,
  ONBOARDING_STORAGE_KEY,
  SEARCH_DEFAULTS_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
  UI_STORAGE_KEY,
  getBrowserPlatform,
  readJson,
  writeJson
} from '../web-storage'
import { hiddenKeybindingActionIds } from '../../../../../shared/keybindings/hidden-actions'
import { getUnavailableKeybindingActionIds } from '../../../../../shared/keybindings/keybinding-feature-gates'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

export type WebKeybindingsApi = NonNullable<PreloadApi['keybindings']>

export const webKeybindingListeners = new Set<(snapshot: KeybindingFileSnapshot) => void>()

let legacySearchDefaults = false

function migrateWebSearchKeybindings(): void {
  const storageKey =
    getWebKeybindingPlatform() === 'darwin'
      ? SEARCH_DEFAULTS_STORAGE_KEY
      : NON_MAC_SEARCH_DEFAULTS_STORAGE_KEY
  const cohort = window.localStorage.getItem(storageKey)
  if (cohort === 'done' || cohort === 'legacy') {
    legacySearchDefaults = cohort === 'legacy'
    return
  }
  legacySearchDefaults = [
    SEARCH_DEFAULTS_STORAGE_KEY,
    SETTINGS_STORAGE_KEY,
    KEYBINDINGS_STORAGE_KEY,
    UI_STORAGE_KEY,
    SESSION_STORAGE_KEY,
    ONBOARDING_STORAGE_KEY,
    GITHUB_CACHE_STORAGE_KEY
  ].some((key) => window.localStorage.getItem(key) !== null)
  if (isChromeOs()) {
    legacySearchDefaults &&= window.localStorage.getItem(SEARCH_DEFAULTS_STORAGE_KEY) !== 'done'
    carryOverChromeOsMacKeybindings()
  }
  window.localStorage.setItem(storageKey, legacySearchDefaults ? 'legacy' : 'done')
}

function isChromeOs(): boolean {
  return navigator.userAgent.includes('CrOS')
}

/** ChromeOS was once detected as a Mac, so its saved shortcuts are in the Mac section. */
function carryOverChromeOsMacKeybindings(): void {
  if (window.localStorage.getItem(KEYBINDINGS_STORAGE_KEY) === null) {
    return
  }
  const document = readWebKeybindingDocument()
  const platforms = normalizeWebPlatformOverrides(document.platforms, [])
  writeJson(KEYBINDINGS_STORAGE_KEY, {
    ...document,
    platforms: { ...platforms, linux: { ...platforms.darwin, ...platforms.linux } }
  })
}

function getWebDefaultOverrides(): KeybindingOverrides {
  if (!legacySearchDefaults) {
    return {}
  }
  // Existing ChromeOS browsers were seeded with the Mac chords.
  return getLegacySearchBindings(isChromeOs() ? 'darwin' : getWebKeybindingPlatform())
}

export function createEmptyWebKeybindingDocument(): WebKeybindingDocument {
  return {
    version: 1,
    keybindings: {},
    platforms: {
      darwin: {},
      linux: {},
      win32: {}
    }
  }
}

export function getWebKeybindingPlatform(): KeybindingPlatform {
  return getKeybindingPlatform(getBrowserPlatform())
}

export function readWebKeybindingDocument(): WebKeybindingDocument {
  const document = readJson(KEYBINDINGS_STORAGE_KEY, createEmptyWebKeybindingDocument())
  return {
    version: 1,
    keybindings: isPlainRecord(document.keybindings)
      ? (document.keybindings as KeybindingOverrides)
      : {},
    platforms: isPlainRecord(document.platforms)
      ? (document.platforms as Partial<Record<KeybindingPlatform, KeybindingOverrides>>)
      : {}
  }
}

// A browser tab cannot host the floating workspace, so its actions are always inert here.
const WEB_INACTIVE_ACTION_IDS = inactiveFloatingWorkspaceActionIds(false)
let webSnapshotGeneration = 0
let snapshotConflictIgnoredKey: string | null = null

/** Read only: a hidden or switched-off action's chord takes no key, but a write still sees it. */
function readConflictIgnoredActionIds(
  settings: Partial<GlobalSettings>
): readonly KeybindingActionId[] {
  return [
    ...WEB_INACTIVE_ACTION_IDS,
    ...hiddenKeybindingActionIds(settings),
    ...getUnavailableKeybindingActionIds(settings)
  ]
}

export function getWebKeybindingSnapshot(): KeybindingFileSnapshot {
  const platform = getWebKeybindingPlatform()
  const diagnostics: KeybindingFileDiagnostic[] = []
  const document = readWebKeybindingDocument()
  const commonOverrides = normalizeStoredWebOverrides(
    document.keybindings,
    'keybindings',
    diagnostics
  )
  const platformOverrides = normalizeWebPlatformOverrides(document.platforms, diagnostics)
  const settings = readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {})
  const conflictIgnoredActionIds = readConflictIgnoredActionIds(settings)
  snapshotConflictIgnoredKey = conflictIgnoredActionIds.join()
  const overrides = removeConflictingWebOverrides(
    platform,
    resolveStoredKeybindingOverrides(
      platform,
      omitRivalKeybindingOverrides(
        platform,
        { ...commonOverrides, ...platformOverrides[platform] },
        diagnostics,
        conflictIgnoredActionIds
      ),
      getWebDefaultOverrides(),
      WEB_INACTIVE_ACTION_IDS,
      getUnavailableKeybindingActionIds(settings)
    ),
    diagnostics,
    conflictIgnoredActionIds
  )
  webSnapshotGeneration += 1

  return {
    path: 'Browser local storage',
    platform,
    exists: window.localStorage.getItem(KEYBINDINGS_STORAGE_KEY) !== null,
    overrides,
    floatingWorkspaceShortcutsActive: false,
    generation: webSnapshotGeneration,
    defaultOverrides: getWebDefaultOverrides(),
    commonOverrides,
    platformOverrides,
    diagnostics
  }
}

export function writeWebKeybindingAction(
  actionId: KeybindingActionId,
  bindings: string[] | null
): KeybindingFileSnapshot {
  if (!isKeybindingActionId(actionId)) {
    throw new Error(`Unknown keybinding action "${String(actionId)}".`)
  }
  const platform = getWebKeybindingPlatform()
  const currentSnapshot = getWebKeybindingSnapshot()
  const normalizedBindings =
    bindings === null
      ? getKeybindingResetBindings(actionId, platform, currentSnapshot.commonOverrides)
      : normalizeKeybindingArrayForAction(actionId, bindings)
  if (normalizedBindings !== null && !Array.isArray(normalizedBindings)) {
    throw new Error(normalizedBindings.ok ? 'Unable to parse shortcut.' : normalizedBindings.error)
  }

  const candidateOverrides = {
    ...currentSnapshot.commonOverrides,
    ...currentSnapshot.platformOverrides[platform]
  }
  if (normalizedBindings === null) {
    const common = currentSnapshot.commonOverrides[actionId]
    if (common) {
      candidateOverrides[actionId] = common
    } else {
      delete candidateOverrides[actionId]
    }
  } else {
    candidateOverrides[actionId] = normalizedBindings
  }
  const settings = readJson<Partial<GlobalSettings>>(SETTINGS_STORAGE_KEY, {})
  const blockingConflict = findKeybindingConflicts(
    platform,
    resolveKeybindingOverrides(
      platform,
      candidateOverrides,
      getWebDefaultOverrides(),
      WEB_INACTIVE_ACTION_IDS
    ),
    {
      includeMainProcessInterception: true,
      includeWorkspaceCapture: true,
      ignoredActionIds: [...WEB_INACTIVE_ACTION_IDS, ...hiddenKeybindingActionIds(settings)]
    }
  ).find((conflict) =>
    keybindingConflictBlocksSave(
      conflict,
      actionId,
      platform,
      currentSnapshot.overrides,
      getUnavailableKeybindingActionIds(settings)
    )
  )
  if (blockingConflict) {
    throw new Error(formatKeybindingWriteConflict(blockingConflict, actionId, platform))
  }

  const activePlatform: KeybindingOverrides = { ...currentSnapshot.platformOverrides[platform] }
  if (normalizedBindings === null) {
    delete activePlatform[actionId]
  } else {
    activePlatform[actionId] = normalizedBindings
  }

  writeJson(KEYBINDINGS_STORAGE_KEY, {
    version: 1,
    keybindings: currentSnapshot.commonOverrides,
    platforms: {
      ...currentSnapshot.platformOverrides,
      darwin: currentSnapshot.platformOverrides.darwin ?? {},
      linux: currentSnapshot.platformOverrides.linux ?? {},
      win32: currentSnapshot.platformOverrides.win32 ?? {},
      [platform]: activePlatform
    }
  } satisfies WebKeybindingDocument)

  const snapshot = getWebKeybindingSnapshot()
  notifyWebKeybindingListeners(snapshot)
  return snapshot
}

export function notifyWebKeybindingListeners(snapshot: KeybindingFileSnapshot): void {
  for (const listener of webKeybindingListeners) {
    listener(snapshot)
  }
}

/** Call after settings are stored: which actions are hidden or switched off decides which chords win. */
export function republishWebKeybindingsForSettings(settings: Partial<GlobalSettings>): void {
  if (
    snapshotConflictIgnoredKey !== null &&
    snapshotConflictIgnoredKey !== readConflictIgnoredActionIds(settings).join()
  ) {
    notifyWebKeybindingListeners(getWebKeybindingSnapshot())
  }
}

export function createWebKeybindingsApi(): WebKeybindingsApi {
  try {
    migrateWebSearchKeybindings()
  } catch (error) {
    console.error('Failed to seed legacy search keybindings:', error)
  }
  return {
    get: () => Promise.resolve(getWebKeybindingSnapshot()),
    ensureFile: () => Promise.resolve(getWebKeybindingSnapshot()),
    setAction: async ({ actionId, bindings }) => writeWebKeybindingAction(actionId, bindings),
    reload: () => {
      const snapshot = getWebKeybindingSnapshot()
      notifyWebKeybindingListeners(snapshot)
      return Promise.resolve(snapshot)
    },
    openFile: () => Promise.resolve(getWebKeybindingSnapshot()),
    revealFile: () => Promise.resolve(getWebKeybindingSnapshot()),
    onChanged: (callback) => {
      webKeybindingListeners.add(callback)
      const onStorage = (event: StorageEvent): void => {
        if (event.key === KEYBINDINGS_STORAGE_KEY) {
          callback(getWebKeybindingSnapshot())
        }
      }
      window.addEventListener('storage', onStorage)
      return () => {
        webKeybindingListeners.delete(callback)
        window.removeEventListener('storage', onStorage)
      }
    }
  }
}
