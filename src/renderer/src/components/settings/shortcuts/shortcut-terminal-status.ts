import {
  getActiveKeybindingsInContext,
  isKeybindingAllowedInTerminal,
  isKeybindingPotentialTerminalConflict
} from '#shared/keybindings/effective'
import { chordYieldsToTerminal } from '#shared/keybindings/matching'
import { parseKeybinding } from '#shared/keybindings/parser'
import type {
  KeybindingDefinition,
  KeybindingOverrides,
  TerminalShortcutPolicy
} from '#shared/keybindings/types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type ShortcutTerminalStatus = {
  label: string
  description: string
}

export function getShortcutTerminalStatus(
  definition: KeybindingDefinition,
  {
    platform,
    keybindings,
    terminalShortcutPolicy
  }: {
    platform: NodeJS.Platform
    keybindings: KeybindingOverrides
    terminalShortcutPolicy: TerminalShortcutPolicy
  },
  effectiveBindings: readonly string[],
  t: Translate = translate
): ShortcutTerminalStatus | undefined {
  if (effectiveBindings.length === 0) {
    return undefined
  }
  if (definition.scope === 'terminal' && isKeybindingAllowedInTerminal(definition)) {
    return {
      label: t('auto.components.settings.ShortcutsPane.cb02e00202', 'Terminal'),
      description: t(
        'auto.components.settings.ShortcutsPane.781cb74d22',
        'Runs from terminal panes.'
      )
    }
  }
  if (isKeybindingAllowedInTerminal(definition)) {
    return {
      label: t('auto.components.settings.ShortcutsPane.25b0004fbf', 'Terminal active'),
      description: t(
        'auto.components.settings.ShortcutsPane.3c0fac059a',
        'Still runs while a terminal has keyboard focus.'
      )
    }
  }
  if (!isKeybindingPotentialTerminalConflict(definition)) {
    return undefined
  }
  const onlyYieldingKeys = effectiveBindings.every((binding) => {
    const parsed = parseKeybinding(binding)
    return (
      parsed !== null &&
      chordYieldsToTerminal(
        definition,
        { alt: parsed.alt, control: parsed.control, meta: parsed.meta || parsed.mod },
        Boolean(parsed.doubleTapModifier)
      )
    )
  })
  const activeInTerminal =
    !onlyYieldingKeys &&
    getActiveKeybindingsInContext(definition, platform, keybindings, {
      context: 'terminal',
      terminalShortcutPolicy
    }).length > 0
  return activeInTerminal
    ? {
        label: t('auto.components.settings.ShortcutsPane.2a0e8aeccf', 'Orca first'),
        description: t(
          'auto.components.settings.ShortcutsPane.dfa8ff612f',
          'Also runs while a terminal or TUI has keyboard focus.'
        )
      }
    : {
        label: t('auto.components.settings.ShortcutsPane.5c65d5db9d', 'Terminal first'),
        description: t(
          'auto.components.settings.ShortcutsPane.f0b35b0b2e',
          'Disabled while a terminal or TUI has keyboard focus.'
        )
      }
}
