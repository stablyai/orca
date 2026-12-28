import type { WorkspaceViewChoice } from '../../../../src/shared/workspace-view/workspace-view-options'
import type { WorktreeCardProperty } from '../../../../src/shared/ui-chrome/ui-chrome-types'

// Flat bot workers use their own host label and omit PR, agent, port and board status rows.
const PHONE_HIDDEN_CARD_PROPERTIES: ReadonlySet<WorktreeCardProperty> = new Set([
  'ports',
  'pr',
  'inline-agents',
  'host',
  'workspace-status'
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
