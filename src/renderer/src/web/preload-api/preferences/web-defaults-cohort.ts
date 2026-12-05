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

/** The App rail rollout's own cohort: a browser that ran an earlier release (any v1 marker) keeps the rail off. */
export const WEB_APP_RAIL_COHORT_STORAGE_KEY = 'orca.web.appRailDefaultsCohort.v1'

type WebCohorts = { existing: boolean; railExisting: boolean }

const isFrozen = (value: string | null): boolean => value === 'existing' || value === 'new'

function freezeCohort(key: string, existing: boolean): boolean {
  try {
    window.localStorage.setItem(key, existing ? 'existing' : 'new')
    return true
  } catch {
    // Full or denied storage: the next read derives the same answer from the same keys.
    return false
  }
}

function readWebCohorts(rawStoredSettings: string | null): WebCohorts {
  const storage = window.localStorage
  const frozen = storage.getItem(WEB_DEFAULTS_COHORT_STORAGE_KEY)
  const frozenRail = storage.getItem(WEB_APP_RAIL_COHORT_STORAGE_KEY)
  const earlierState = (): boolean =>
    rawStoredSettings !== null ||
    EARLIER_STATE_STORAGE_KEYS.some((key) => storage.getItem(key) !== null) ||
    SEARCH_SEED_STORAGE_KEYS.some((key) => storage.getItem(key) === 'legacy')
  const cohorts = {
    existing: isFrozen(frozen) ? frozen === 'existing' : earlierState(),
    // A v1 marker frozen as new still means an earlier release ran here, possibly without saving settings.
    railExisting: isFrozen(frozenRail)
      ? frozenRail === 'existing'
      : frozen !== null || earlierState()
  }
  // Rail first: if it cannot be kept, leave v1 unwritten too so the next read still sees this browser as fresh.
  if (
    !isFrozen(frozenRail) &&
    !freezeCohort(WEB_APP_RAIL_COHORT_STORAGE_KEY, cohorts.railExisting)
  ) {
    return cohorts
  }
  if (!isFrozen(frozen)) {
    freezeCohort(WEB_DEFAULTS_COHORT_STORAGE_KEY, cohorts.existing)
  }
  return cohorts
}

export function seedBrowserCohortDefaults(
  settings: Partial<GlobalSettings>,
  rawStoredSettings: string | null
): void {
  if (typeof settings.nativeChatComposerDetails !== 'boolean') {
    settings.nativeChatComposerDetails = true
  }
  const { existing, railExisting } = readWebCohorts(rawStoredSettings)
  // A browser created before v2 may still belong to the frozen 'new' cohort.
  if (existing || rawStoredSettings !== null) {
    if (typeof settings.experimentalWorktreeCardV2 !== 'boolean') {
      settings.experimentalWorktreeCardV2 = false
    }
    if (typeof settings.worktreeCardStyleInSettings !== 'boolean') {
      settings.worktreeCardStyleInSettings = true
    }
  }
  if (railExisting) {
    if (typeof settings.experimentalAppRail !== 'boolean') {
      settings.experimentalAppRail = false
    }
    if (typeof settings.experimentalActivityCenter !== 'boolean') {
      settings.experimentalActivityCenter = false
    }
  }
  if (existing && typeof settings.showMobileButton !== 'boolean') {
    settings.showMobileButton = true
  }
}
