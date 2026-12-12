import {
  getEffectiveKeybindingsForDefinition,
  keybindingIsActiveInContext
} from '../../../../../shared/keybindings/effective'
import { keybindingMatchesInput } from '../../../../../shared/keybindings/matching'
import { openInKeybindingActionId } from '../../../../../shared/keybindings/open-in-keybindings'
import type {
  KeybindingDefinition,
  KeybindingInput,
  KeybindingMatchOptions,
  KeybindingOverrides,
  OpenInKeybindingActionId
} from '../../../../../shared/keybindings/types'
import type { OpenInApplication } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { translate } from '@/i18n/i18n'

export type OpenInKeybindingEntry = {
  application: OpenInApplication
  definition: KeybindingDefinition
}

// Unbound by default: the apps are user-defined, so no default chord could be safe for all of them.
function openInKeybindingDefinition(
  id: OpenInKeybindingActionId,
  application: OpenInApplication
): KeybindingDefinition {
  return {
    id,
    title: translate('keybindings.title.openWorkspaceInApp', 'Open workspace in {{app}}', {
      app: application.label
    }),
    group: 'Global',
    scope: 'global',
    searchKeywords: [
      'shortcut',
      'open in',
      'editor',
      'workspace',
      'worktree',
      application.label.toLowerCase()
    ],
    defaultBindings: { darwin: [], linux: [], win32: [] }
  }
}

export function buildOpenInKeybindingEntries(
  applications: readonly OpenInApplication[]
): OpenInKeybindingEntry[] {
  return applications.flatMap((application) => {
    const id = openInKeybindingActionId(application.id)
    return id ? [{ application, definition: openInKeybindingDefinition(id, application) }] : []
  })
}

export function findOpenInApplicationForKeybinding(
  applications: readonly OpenInApplication[],
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions = {}
): OpenInApplication | null {
  for (const application of applications) {
    const id = openInKeybindingActionId(application.id)
    // Rows have no defaults, so an app without an override cannot match; skip building its row.
    if (!id || !overrides?.[id]?.length) {
      continue
    }
    const definition = openInKeybindingDefinition(id, application)
    if (!keybindingIsActiveInContext(definition, options)) {
      continue
    }
    const matches = getEffectiveKeybindingsForDefinition(definition, platform, overrides).some(
      (binding) => keybindingMatchesInput(binding, input, platform)
    )
    if (matches) {
      return application
    }
  }
  return null
}
