import { useLayoutEffect, useRef, useState } from 'react'
import { KEYBINDING_DEFINITIONS } from '../../../../shared/keybindings/definitions'
import { getEffectiveKeybindingsForDefinition } from '../../../../shared/keybindings/effective'
import {
  canUsePhysicalCodeFallback,
  logicalKeyTokenFromInput,
  numpadCodeKeyTokenFromInput,
  physicalCodeKeyTokenFromInput
} from '../../../../shared/keybindings/input-key-identities'
import { isShiftAgnosticKeyToken } from '../../../../shared/keybindings/matching-key'
import { hasModifier, parseKeybinding } from '../../../../shared/keybindings/parser'
import type { KeybindingInput, KeybindingOverrides } from '../../../../shared/keybindings/types'
import { pluginCommandKeybindingDefinition } from '@/lib/plugins/commands/plugin-command-keybindings'
import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'

/** Keys bound with no modifier other than Shift, split by whether Shift is held. */
export type GlobalBareShortcutKeys = {
  readonly plain: ReadonlySet<string>
  readonly shifted: ReadonlySet<string>
}

export function buildGlobalBareShortcutKeys(
  overrides: KeybindingOverrides,
  commands: readonly ActivePluginCommand[],
  platform: NodeJS.Platform
): GlobalBareShortcutKeys {
  const plain = new Set<string>()
  const shifted = new Set<string>()
  const addBareKeys = (bindings: readonly string[]): void => {
    for (const binding of bindings) {
      const parsed = parseKeybinding(binding)
      if (
        !parsed ||
        parsed.doubleTapModifier ||
        parsed.mod ||
        parsed.meta ||
        parsed.control ||
        parsed.alt
      ) {
        continue
      }
      // Why: the matcher ignores Shift for these keys, so either Shift state can fire them.
      if (isShiftAgnosticKeyToken(parsed.key)) {
        plain.add(parsed.key)
        shifted.add(parsed.key)
      } else {
        ;(parsed.shift ? shifted : plain).add(parsed.key)
      }
    }
  }
  // Why: every definition, not only the ones the handler dispatches today, so a new branch cannot be skipped.
  for (const definition of KEYBINDING_DEFINITIONS) {
    addBareKeys(getEffectiveKeybindingsForDefinition(definition, platform, overrides))
  }
  for (const command of commands) {
    addBareKeys(
      getEffectiveKeybindingsForDefinition(
        pluginCommandKeybindingDefinition(command),
        platform,
        overrides
      )
    )
  }
  return { plain, shifted }
}

// Why: false only when no binding can match; any chord with Cmd/Ctrl/Alt still goes to the full matcher.
export function couldMatchGlobalShortcut(
  keys: GlobalBareShortcutKeys,
  input: KeybindingInput
): boolean {
  if (
    input.doubleTapModifier ||
    hasModifier(input, 'meta') ||
    hasModifier(input, 'control') ||
    hasModifier(input, 'alt')
  ) {
    return true
  }
  const candidates = hasModifier(input, 'shift') ? keys.shifted : keys.plain
  if (candidates.size === 0) {
    return false
  }
  const logical = logicalKeyTokenFromInput(input)
  const numpad = numpadCodeKeyTokenFromInput(input)
  const physical = canUsePhysicalCodeFallback(input) ? physicalCodeKeyTokenFromInput(input) : null
  return (
    (logical !== null && candidates.has(logical)) ||
    (numpad !== null && candidates.has(numpad)) ||
    (physical !== null && candidates.has(physical))
  )
}

/** Stable filter for a once-registered listener; reads the index rebuilt when bindings or commands change. */
export function useShortcutKeyFilter(
  overrides: KeybindingOverrides,
  commands: readonly ActivePluginCommand[],
  platform: NodeJS.Platform
): (input: KeybindingInput) => boolean {
  const keysRef = useRef<GlobalBareShortcutKeys | null>(null)
  useLayoutEffect(() => {
    keysRef.current = buildGlobalBareShortcutKeys(overrides, commands, platform)
  }, [overrides, commands, platform])
  const [filter] = useState(
    () =>
      (input: KeybindingInput): boolean =>
        keysRef.current === null || couldMatchGlobalShortcut(keysRef.current, input)
  )
  return filter
}
