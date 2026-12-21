import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { pluginCommandKeybindingDefinition } from '@/lib/plugins/commands/plugin-command-keybindings'
import { keybindingMatchesInput } from '../../../../shared/keybindings/matching'
import {
  getEffectiveKeybindingsForAction,
  getEffectiveKeybindingsForDefinition
} from '../../../../shared/keybindings/effective'
import { parseKeybinding } from '../../../../shared/keybindings/parser'
import { isOpenInKeybindingActionId } from '../../../../shared/keybindings/open-in-keybindings'
import type { KeybindingActionId, KeybindingOverrides } from '../../../../shared/keybindings/types'
import { PLUGIN_COMMAND_ALIAS_ACTION_IDS } from '../../../../shared/plugins/contributions/plugin-command-actions'
import type { ShortcutDispatchInput } from '../../lib/app-commands/app-command-handlers'

export const DEFERRED_APP_ACTIONS_WITH_PLUGINS: readonly KeybindingActionId[] = [
  'sidebar.childWorkspaces.toggle',
  'view.plugins',
  ...PLUGIN_COMMAND_ALIAS_ACTION_IDS
]

export const DEFERRED_APP_ACTIONS_NO_PLUGINS: readonly KeybindingActionId[] = [
  'sidebar.childWorkspaces.toggle',
  ...PLUGIN_COMMAND_ALIAS_ACTION_IDS
]

const GLOBAL_DISPATCH_ACTION_IDS: readonly KeybindingActionId[] = [
  ...new Set<KeybindingActionId>([
    'sidebar.search.toggle',
    'tab.close',
    'floatingWorkspace.maximize',
    ...DEFERRED_APP_ACTIONS_WITH_PLUGINS,
    'sourceControl.sendReviewNotes'
  ])
]

function isBareOrShiftOnlyBinding(binding: string): boolean {
  const parsed = parseKeybinding(binding)
  return (
    parsed !== null &&
    !parsed.mod &&
    !parsed.meta &&
    !parsed.control &&
    !parsed.alt &&
    !parsed.doubleTapModifier
  )
}

function collectBareOrShiftOnlyBindings(
  platform: NodeJS.Platform,
  actionIds: readonly KeybindingActionId[],
  overrides: KeybindingOverrides | undefined,
  pluginCommands: readonly ActivePluginCommand[]
): string[] {
  const result: string[] = []
  for (const actionId of actionIds) {
    for (const binding of getEffectiveKeybindingsForAction(actionId, platform, overrides)) {
      if (isBareOrShiftOnlyBinding(binding)) {
        result.push(binding)
      }
    }
  }
  for (const command of pluginCommands) {
    const definition = pluginCommandKeybindingDefinition(command)
    for (const binding of getEffectiveKeybindingsForDefinition(definition, platform, overrides)) {
      if (isBareOrShiftOnlyBinding(binding)) {
        result.push(binding)
      }
    }
  }
  // Open in rows have no defaults, so their overrides are their only bindings.
  for (const [actionId, bindings] of Object.entries(overrides ?? {})) {
    if (isOpenInKeybindingActionId(actionId)) {
      result.push(...(bindings ?? []).filter(isBareOrShiftOnlyBinding))
    }
  }
  return result
}

export function createBareOrShiftOnlyKeybindingMatcher(
  platform: NodeJS.Platform,
  actionIds: readonly KeybindingActionId[] = GLOBAL_DISPATCH_ACTION_IDS
) {
  let cachedOverrides: KeybindingOverrides | undefined
  let cachedPluginCommands: readonly ActivePluginCommand[] | undefined
  let cachedBindings: string[] = []

  return function canSkipPlainKeystroke(
    input: ShortcutDispatchInput,
    overrides: KeybindingOverrides | undefined,
    pluginCommands: readonly ActivePluginCommand[]
  ): boolean {
    if (
      input.doubleTapModifier ||
      input.metaKey ||
      input.ctrlKey ||
      input.altKey ||
      input.altGraph
    ) {
      return false
    }
    const samePlugins =
      cachedPluginCommands === pluginCommands ||
      (cachedPluginCommands !== undefined &&
        cachedPluginCommands.length === 0 &&
        pluginCommands.length === 0)
    if (!samePlugins || cachedOverrides !== overrides) {
      cachedOverrides = overrides
      cachedPluginCommands = pluginCommands
      cachedBindings = collectBareOrShiftOnlyBindings(
        platform,
        actionIds,
        overrides,
        pluginCommands
      )
    }
    if (cachedBindings.length === 0) {
      return true
    }
    return !cachedBindings.some((binding) => keybindingMatchesInput(binding, input, platform))
  }
}

export function dispatchLazyAppActions<TActionId extends string>(
  actionIds: readonly TActionId[],
  matchAction: (actionId: TActionId) => boolean,
  buildHandlers: () => ReadonlyMap<TActionId, () => boolean>
): boolean {
  let handlers: ReadonlyMap<TActionId, () => boolean> | null = null
  for (const actionId of actionIds) {
    if (!matchAction(actionId)) {
      continue
    }
    if (handlers === null) {
      handlers = buildHandlers()
    }
    if (handlers.get(actionId)?.() === true) {
      return true
    }
  }
  return false
}
