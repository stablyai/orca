import type { WorkspaceViewChoice } from '#shared/workspace-view/workspace-view-options'
import type { WorktreeCardProperty } from '#shared/ui-chrome/ui-chrome-types'

// Flat bot workers use their own host label and omit PR, agent and port rows; the phone renders no tag chips yet.
const PHONE_HIDDEN_CARD_PROPERTIES: ReadonlySet<WorktreeCardProperty> = new Set([
  'ports',
  'pr',
  'inline-agents',
  'host',
  'tags'
])

export function phoneCardPropertyChoices<Choice extends WorkspaceViewChoice<WorktreeCardProperty>>(
  choices: readonly Choice[]
): Choice[] {
  return choices.filter((choice) => !PHONE_HIDDEN_CARD_PROPERTIES.has(choice.id))
}

export function withoutPhoneHiddenProperties(
  properties: readonly WorktreeCardProperty[]
): WorktreeCardProperty[] {
  return properties.filter((property) => !PHONE_HIDDEN_CARD_PROPERTIES.has(property))
}
