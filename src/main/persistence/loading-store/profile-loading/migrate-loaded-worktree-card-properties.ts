import {
  getWorktreeCardModeProperties,
  isCurrentCompactWorktreeCardProperties,
  isDefaultedCompactWorktreeCardProperties,
  normalizeWorktreeCardProperties
} from '#shared/worktree/row-display/card-properties'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { readDeprecatedExperimentFlag } from '../../applying-settings/onboarding-normalization'

type CardProperties = PersistedState['ui']['worktreeCardProperties']
type CardProperty = CardProperties[number]

const withProperty = (properties: CardProperties, property: CardProperty): CardProperties =>
  properties.includes(property) ? properties : [...properties, property]

/** Adds each property that shipped after this profile last chose its card, once per property. */
function backfillCardProperties(
  saved: CardProperties,
  parsed: PersistedState,
  loadedCompactWorktreeCards: boolean
): CardProperties {
  let properties = saved
  // Someone who had the retired experiment on and lacks inline agents unchecked them on purpose.
  if (
    parsed.ui?._inlineAgentsDefaultedForAllUsers !== true &&
    !readDeprecatedExperimentFlag(parsed)
  ) {
    properties = withProperty(properties, 'inline-agents')
  }
  if (parsed.ui?._expandedWorktreeCardPropertiesDefaulted !== true) {
    // Preserve cards formerly coupled to issue visibility or always shown.
    if (properties.includes('issue')) {
      properties = withProperty(properties, 'linear-issue')
    }
    properties = withProperty(properties, 'ports')
  }
  // Jira arrived after the expansion migration, so it needs a separate backfill guard.
  if (parsed.ui?._jiraIssueWorktreeCardPropertyDefaulted !== true) {
    properties = withProperty(properties, 'jira-issue')
  }
  // Preserve the formerly unconditional host pill once when making it configurable.
  if (parsed.ui?._hostWorktreeCardPropertyDefaulted !== true) {
    properties = withProperty(properties, 'host')
  }
  // Tags joined the Default-mode list after profiles saved theirs; Compact's preset stays quiet.
  if (parsed.ui?._tagsWorktreeCardPropertyDefaulted !== true && !loadedCompactWorktreeCards) {
    properties = withProperty(properties, 'tags')
  }
  return properties
}

/** The card properties to save instead of the loaded ones, or undefined to keep them. */
export function migrateLoadedWorktreeCardProperties(
  parsed: PersistedState,
  loadedCompactWorktreeCards: boolean
): CardProperties | undefined {
  const saved = parsed.ui?.worktreeCardProperties
  if (!Array.isArray(saved)) {
    return undefined
  }
  if (
    loadedCompactWorktreeCards &&
    parsed.ui?._worktreeCardModeDefaulted === true &&
    isDefaultedCompactWorktreeCardProperties(saved)
  ) {
    // Only legacy presets need rewriting; returning a current one would save on every load.
    return isCurrentCompactWorktreeCardProperties(saved)
      ? undefined
      : getWorktreeCardModeProperties('Compact')
  }
  const normalized = normalizeWorktreeCardProperties(
    backfillCardProperties(saved, parsed, loadedCompactWorktreeCards)
  )
  const changed =
    normalized.length !== saved.length ||
    normalized.some((property, index) => property !== saved[index])
  return changed ? normalized : undefined
}
