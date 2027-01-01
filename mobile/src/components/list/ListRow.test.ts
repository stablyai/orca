import { createElement, type ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronRight: 'ChevronRight',
  ChevronsUpDown: 'ChevronsUpDown'
}))

vi.mock('react-native', () => ({
  useWindowDimensions: () => ({ fontScale: 1 }),
  Platform: { OS: 'ios' },
  Pressable: 'Pressable',
  StyleSheet: { create: <T>(styles: T): T => styles },
  Text: 'Text',
  View: 'View'
}))

import { ListRow } from './ListRow'

let rendered: ReactTestRenderer | null = null

afterEach(() => {
  act(() => rendered?.unmount())
  rendered = null
})

function spokenLabel(props: Omit<ComponentProps<typeof ListRow>, 'onPress'>): unknown {
  act(() => {
    rendered?.unmount()
    rendered = create(createElement(ListRow, { ...props, onPress: () => {} }))
  })
  return rendered!.root.find((node) => String(node.type) === 'Pressable').props.accessibilityLabel
}

describe('ListRow spoken label', () => {
  it('reads the title and second line together by default', () => {
    expect(spokenLabel({ title: 'Fix login redirect', subtitle: 'New · Planned · by you' })).toBe(
      'Fix login redirect, New · Planned · by you'
    )
    expect(
      spokenLabel({ title: 'Notes server', subtitle: 'Needs sign-in', value: 'Sign in' })
    ).toBe('Notes server, Needs sign-in, Sign in')
    expect(
      spokenLabel({
        title: 'Daily triage',
        subtitle: 'Weekdays at 9:00 AM',
        subtitleNote: { text: 'Needs sign-in', color: '#f59e0b' }
      })
    ).toBe('Daily triage, Weekdays at 9:00 AM, Needs sign-in')
    expect(
      spokenLabel({
        title: 'Deploy check',
        subtitleLead: { text: 'Checks failed', color: '#ef4444' },
        subtitle: 'example-web #42'
      })
    ).toBe('Deploy check, Checks failed, example-web #42')
    expect(
      spokenLabel({
        title: 'Daily triage',
        subtitle: 'Weekdays at 9:00 AM',
        subtitleContent: createElement('Text', null, 'Formatted')
      })
    ).toBe('Daily triage, Weekdays at 9:00 AM')
  })

  it('keeps rows with no plain-text second line unchanged', () => {
    expect(spokenLabel({ title: 'Settings' })).toBe('Settings')
    expect(spokenLabel({ title: 'Theme', value: 'Dark' })).toBe('Theme, Dark')
    expect(spokenLabel({ title: 'Settings', subtitle: '' })).toBe('Settings')
    expect(spokenLabel({ title: 'Settings', subtitle: '   ' })).toBe('Settings')
    expect(
      spokenLabel({
        title: 'Settings',
        detail: createElement('Text', null, 'Extra detail')
      })
    ).toBe('Settings')
    expect(
      spokenLabel({
        title: 'Daily triage',
        subtitleNote: { text: 'Needs sign-in', color: '#f59e0b' }
      })
    ).toBe('Daily triage')
  })

  it('preserves an explicit accessibilityLabel verbatim', () => {
    expect(
      spokenLabel({
        title: 'Notes server',
        subtitle: 'Needs sign-in',
        value: 'Sign in',
        accessibilityLabel: 'Open Notes server'
      })
    ).toBe('Open Notes server')
  })
})
