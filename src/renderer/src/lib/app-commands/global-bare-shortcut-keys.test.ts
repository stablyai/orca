import { describe, expect, it } from 'vitest'
import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { findPluginCommandForKeybinding } from '@/lib/plugins/commands/plugin-command-keybindings'
import { KEYBINDING_DEFINITIONS } from '../../../../shared/keybindings/definitions'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import type { KeybindingInput, KeybindingOverrides } from '../../../../shared/keybindings/types'
import { buildGlobalBareShortcutKeys, couldMatchGlobalShortcut } from './global-bare-shortcut-keys'

function command(id: string, key: string): ActivePluginCommand {
  return {
    id,
    title: id,
    context: 'global',
    handler: { type: 'worker' },
    keybindings: [{ key, when: 'global' }],
    pluginKey: 'test-plugin',
    pluginName: 'Test'
  }
}

const PLAIN_KEYS: Pick<KeybindingInput, 'key' | 'code'>[] = [
  ...'abcdefghijklmnopqrstuvwxyz'.split('').map((c) => ({ key: c, code: `Key${c.toUpperCase()}` })),
  ...'0123456789'.split('').map((d) => ({ key: d, code: `Digit${d}` })),
  ...Array.from({ length: 12 }, (_, i) => ({ key: `F${i + 1}`, code: `F${i + 1}` })),
  { key: 'Escape', code: 'Escape' },
  { key: 'Enter', code: 'Enter' },
  { key: 'Tab', code: 'Tab' },
  { key: 'Delete', code: 'Delete' },
  { key: 'Insert', code: 'Insert' },
  { key: 'ArrowUp', code: 'ArrowUp' },
  { key: '/', code: 'Slash' },
  { key: '?', code: 'Slash' },
  { key: '+', code: 'Equal' },
  { key: '+', code: 'NumpadAdd' },
  { key: 'Dead', code: 'KeyQ' },
  { key: 'Unidentified', code: 'Digit7' }
]

const OVERRIDES: KeybindingOverrides = {
  'sidebar.left.toggle': ['F9'],
  'sidebar.search.toggle': ['Shift+F10'],
  'view.plugins': ['Plus']
}
const COMMANDS = [command('letter', 'Q'), command('digit', '7'), command('shifted', 'Shift+/')]

describe('couldMatchGlobalShortcut', () => {
  it.each(['darwin', 'linux', 'win32'] as const)(
    'never rejects a plain or Shift-only key that a binding matches on %s',
    (platform) => {
      const keys = buildGlobalBareShortcutKeys(OVERRIDES, COMMANDS, platform)
      const matchedInputs: string[] = []
      for (const shiftKey of [false, true]) {
        for (const base of PLAIN_KEYS) {
          const input: KeybindingInput = { ...base, shiftKey }
          const matched =
            KEYBINDING_DEFINITIONS.some((definition) =>
              keybindingMatchesAction(definition.id, input, platform, OVERRIDES)
            ) || findPluginCommandForKeybinding(COMMANDS, input, platform, OVERRIDES, true) !== null
          if (matched) {
            matchedInputs.push(JSON.stringify(input))
            expect(couldMatchGlobalShortcut(keys, input), JSON.stringify(input)).toBe(true)
          }
        }
      }
      // Guards against a vacuous pass: each bare binding above must be hit by some input.
      expect(matchedInputs.length).toBeGreaterThanOrEqual(8)
    }
  )

  it('rejects unbound plain and Shift-only letters but passes any Cmd/Ctrl/Alt chord', () => {
    const keys = buildGlobalBareShortcutKeys({}, [], 'linux')
    expect(couldMatchGlobalShortcut(keys, { key: 'a', code: 'KeyA' })).toBe(false)
    expect(couldMatchGlobalShortcut(keys, { key: 'A', code: 'KeyA', shiftKey: true })).toBe(false)
    expect(couldMatchGlobalShortcut(keys, { key: 'a', code: 'KeyA', ctrlKey: true })).toBe(true)
    expect(couldMatchGlobalShortcut(keys, { key: 'a', code: 'KeyA', altKey: true })).toBe(true)
    expect(couldMatchGlobalShortcut(keys, { doubleTapModifier: 'Shift' })).toBe(true)
  })

  it('admits a bare key once a plugin command registered later binds it', () => {
    const f8 = { key: 'F8', code: 'F8' }
    const before = buildGlobalBareShortcutKeys({}, [], 'linux')
    expect(couldMatchGlobalShortcut(before, f8)).toBe(false)
    const after = buildGlobalBareShortcutKeys({}, [command('late', 'F8')], 'linux')
    expect(couldMatchGlobalShortcut(after, f8)).toBe(true)
  })
})
