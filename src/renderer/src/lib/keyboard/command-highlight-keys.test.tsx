// @vitest-environment happy-dom

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { getWindowedCommandNavigation } from '@/lib/list-interaction/windowed-command-navigation'
import { isCommandHighlightKey } from './command-highlight-keys'

afterEach(() => {
  cleanup()
})

const ITEMS = ['first', 'second', 'third'] as const

function renderThreeItemCommand(props: { defaultValue?: string; vimBindings?: boolean } = {}) {
  render(
    <Command
      label="Test picker"
      shouldFilter={false}
      defaultValue={props.defaultValue ?? 'second'}
      vimBindings={props.vimBindings}
    >
      <CommandInput aria-label="Search" />
      <CommandList>
        <CommandItem value="first">First</CommandItem>
        <CommandItem value="second">Second</CommandItem>
        <CommandItem value="third">Third</CommandItem>
      </CommandList>
    </Command>
  )
  const input = document.querySelector<HTMLInputElement>('[cmdk-input]')
  if (!input) {
    throw new Error('Expected cmdk input')
  }
  return {
    input,
    selectedValue: () =>
      document.querySelector('[cmdk-item][aria-selected="true"]')?.getAttribute('data-value') ??
      null
  }
}

type SyncCase = {
  label: string
  key: string
  code: string
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  metaKey?: boolean
  altGraph?: boolean
  expected: 'first' | 'second' | 'third'
}

const SYNC_CASES: readonly SyncCase[] = [
  // Non-Latin layouts fall back to physical KeyN/J/P/K
  { label: 'Russian Ctrl+N', key: 'т', code: 'KeyN', ctrlKey: true, expected: 'third' },
  { label: 'Russian Ctrl+J', key: 'о', code: 'KeyJ', ctrlKey: true, expected: 'third' },
  { label: 'Russian Ctrl+P', key: 'з', code: 'KeyP', ctrlKey: true, expected: 'first' },
  { label: 'Russian Ctrl+K', key: 'л', code: 'KeyK', ctrlKey: true, expected: 'first' },
  { label: 'Russian CapsLock Ctrl+J', key: 'О', code: 'KeyJ', ctrlKey: true, expected: 'third' },
  { label: 'Greek Ctrl+J', key: 'ξ', code: 'KeyJ', ctrlKey: true, expected: 'third' },
  { label: 'Greek Ctrl+K', key: 'κ', code: 'KeyK', ctrlKey: true, expected: 'first' },
  { label: 'Hebrew Ctrl+J', key: 'ח', code: 'KeyJ', ctrlKey: true, expected: 'third' },
  { label: 'Arabic Ctrl+J', key: 'ت', code: 'KeyJ', ctrlKey: true, expected: 'third' },
  { label: 'Korean Ctrl+J', key: 'ㅓ', code: 'KeyJ', ctrlKey: true, expected: 'third' },
  { label: 'Thai Ctrl+N (mark)', key: '\u0e37', code: 'KeyN', ctrlKey: true, expected: 'third' },
  { label: 'Thai Ctrl+J (mark)', key: '\u0e48', code: 'KeyJ', ctrlKey: true, expected: 'third' },
  { label: 'Thai Ctrl+P', key: 'ย', code: 'KeyP', ctrlKey: true, expected: 'first' },
  { label: 'Thai Ctrl+K', key: 'า', code: 'KeyK', ctrlKey: true, expected: 'first' },
  { label: 'Lao Ctrl+J (mark)', key: '\u0ec8', code: 'KeyJ', ctrlKey: true, expected: 'third' },
  { label: 'Khmer Ctrl+J (mark)', key: '\u17d2', code: 'KeyJ', ctrlKey: true, expected: 'third' },

  // Latin remaps (Dvorak, Colemak) follow logical key
  { label: 'Dvorak Ctrl+J on KeyC', key: 'j', code: 'KeyC', ctrlKey: true, expected: 'third' },
  { label: 'Colemak Ctrl+K on KeyN', key: 'k', code: 'KeyN', ctrlKey: true, expected: 'first' },
  { label: 'Dvorak Ctrl+H on KeyJ', key: 'h', code: 'KeyJ', ctrlKey: true, expected: 'second' },
  { label: 'Colemak Ctrl+E on KeyK', key: 'e', code: 'KeyK', ctrlKey: true, expected: 'second' },

  // Accented Latin, Latin CapsLock, Shift, AltGr, plain typing, combining acute, dead/IME keys stay put
  { label: 'German Ctrl+ü on KeyK', key: 'ü', code: 'KeyK', ctrlKey: true, expected: 'second' },
  { label: 'US CapsLock Ctrl+J', key: 'J', code: 'KeyJ', ctrlKey: true, expected: 'second' },
  {
    label: 'Russian Ctrl+Shift+J',
    key: 'О',
    code: 'KeyJ',
    ctrlKey: true,
    shiftKey: true,
    expected: 'second'
  },
  {
    label: 'AltGr Ctrl+Alt+о',
    key: 'о',
    code: 'KeyJ',
    ctrlKey: true,
    altKey: true,
    expected: 'second'
  },
  {
    label: 'AltGraph state + о',
    key: 'о',
    code: 'KeyJ',
    ctrlKey: true,
    altGraph: true,
    expected: 'second'
  },
  {
    label: 'Inherited combining acute',
    key: '\u0301',
    code: 'KeyJ',
    ctrlKey: true,
    expected: 'second'
  },
  { label: 'Plain Russian о', key: 'о', code: 'KeyJ', ctrlKey: false, expected: 'second' },
  { label: 'Dead key with Ctrl', key: 'Dead', code: 'KeyJ', ctrlKey: true, expected: 'second' },
  {
    label: 'IME Process with Ctrl',
    key: 'Process',
    code: 'KeyJ',
    ctrlKey: true,
    expected: 'second'
  }
]

describe('isCommandHighlightKey, windowed navigation, and cmdk patch parity', () => {
  it('keeps isCommandHighlightKey, windowed navigation, and cmdk highlight movement in sync', () => {
    for (const c of SYNC_CASES) {
      const { input, selectedValue } = renderThreeItemCommand({ defaultValue: 'second' })
      const eventInit = {
        key: c.key,
        code: c.code,
        ctrlKey: c.ctrlKey ?? false,
        altKey: c.altKey ?? false,
        shiftKey: c.shiftKey ?? false,
        metaKey: c.metaKey ?? false
      }
      const domEvent = new KeyboardEvent('keydown', {
        ...eventInit,
        bubbles: true,
        cancelable: true
      })
      if (c.altGraph) {
        Object.defineProperty(domEvent, 'getModifierState', {
          value: (mod: string) => mod === 'AltGraph'
        })
      }

      const helperMatched = isCommandHighlightKey(domEvent)
      const windowedNav = getWindowedCommandNavigation(domEvent, ITEMS, 'second')
      fireEvent(input, domEvent)
      const after = selectedValue()

      expect(after, `${c.label}: cmdk selection`).toBe(c.expected)
      expect(helperMatched, `${c.label}: isCommandHighlightKey matches cmdk`).toBe(
        after !== 'second'
      )
      expect(windowedNav?.targetId ?? 'second', `${c.label}: windowed navigation`).toBe(c.expected)
      cleanup()
    }
  })

  it('ignores non-Latin Ctrl+J during IME composition and when vimBindings is false', () => {
    const { input, selectedValue } = renderThreeItemCommand({ defaultValue: 'second' })
    fireEvent.keyDown(input, { key: 'о', code: 'KeyJ', ctrlKey: true, isComposing: true })
    expect(selectedValue()).toBe('second')
    cleanup()

    const disabled = renderThreeItemCommand({ defaultValue: 'second', vimBindings: false })
    fireEvent.keyDown(disabled.input, { key: 'о', code: 'KeyJ', ctrlKey: true })
    expect(disabled.selectedValue()).toBe('second')
  })
})
