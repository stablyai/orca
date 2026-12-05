import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  GITHUB_CACHE_STORAGE_KEY,
  KEYBINDINGS_STORAGE_KEY,
  NON_MAC_SEARCH_DEFAULTS_STORAGE_KEY,
  ONBOARDING_STORAGE_KEY,
  SEARCH_DEFAULTS_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  UI_STORAGE_KEY
} from '../web-storage'

/** Frozen on first read so later first-run writes cannot make a fresh browser look existing. */
export const WEB_DEFAULTS_COHORT_STORAGE_KEY = 'orca.web.defaultsCohort.v1'

// The keybinding seeds record 'legacy' only when they found earlier Orca state; 'done' means fresh.
const SEARCH_SEED_STORAGE_KEYS = [SEARCH_DEFAULTS_STORAGE_KEY, NON_MAC_SEARCH_DEFAULTS_STORAGE_KEY]

const EARLIER_STATE_STORAGE_KEYS = [
  UI_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  ONBOARDING_STORAGE_KEY,
  GITHUB_CACHE_STORAGE_KEY,
  KEYBINDINGS_STORAGE_KEY
]

function isExistingWebBrowser(rawStoredSettings: string | null): boolean {
  const storage = window.localStorage
  const frozen = storage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)
  if (frozen === 'existing' || frozen === 'new') {
    return frozen === 'existing'
  }
  const existing =
    rawStoredSettings !== null ||
    EARLIER_STATE_STORAGE_KEYS.some((key) => storage.getItem(key) !== null) ||
    SEARCH_SEED_STORAGE_KEYS.some((key) => storage.getItem(key) === 'legacy')
  try {
    storage.setItem(WEB_DEFAULTS_COHORT_STORAGE_KEY, existing ? 'existing' : 'new')
  } catch {
    // Full or denied storage: the next read derives the same answer from the same keys.
  }
  return existing
}

export function seedBrowserCohortDefaults(
  settings: Partial<GlobalSettings>,
  rawStoredSettings: string | null
): void {
  if (typeof settings.nativeChatComposerDetails !== 'boolean') {
    settings.nativeChatComposerDetails = true
  }
  const existing = isExistingWebBrowser(rawStoredSettings)
  // A browser created before v2 may still belong to the frozen 'new' cohort.
  if (existing || rawStoredSettings !== null) {
    if (typeof settings.experimentalWorktreeCardV2 !== 'boolean') {
      settings.experimentalWorktreeCardV2 = false
    }
    if (typeof settings.worktreeCardStyleInSettings !== 'boolean') {
      settings.worktreeCardStyleInSettings = true
    }
  }
  if (!existing) {
    return
  }
  if (typeof settings.experimentalAppRail !== 'boolean') {
    settings.experimentalAppRail = false
  }
  if (typeof settings.experimentalActivityCenter !== 'boolean') {
    settings.experimentalActivityCenter = false
  }
  if (typeof settings.showMobileButton !== 'boolean') {
    settings.showMobileButton = true
  }
}
