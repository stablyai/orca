import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { HostServerUpdateFailedRow } from './HostServerUpdateFailedRow'

vi.mock('react-native', () => ({
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios },
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, flatten: (s: unknown) => s },
  Text: 'Text',
  View: 'View'
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  const shown = tree
  if (shown) {
    act(() => shown.unmount())
  }
  tree = null
})

const REASON = 'ssh: connect to host build-box port 22: Connection refused'

function renderRow(reason: string): ReactTestInstance {
  act(() => {
    tree = create(
      createElement(HostServerUpdateFailedRow, {
        title: 'build-box',
        leading: null,
        reason,
        online: true,
        onTryAgain: () => {}
      })
    )
  })
  return tree!.root
}

const texts = (root: ReactTestInstance): string[] =>
  root
    .findAll((node) => node.type === 'Text')
    .map((node) =>
      [node.props.children]
        .flat(Infinity)
        .filter((c) => typeof c === 'string')
        .join('')
    )

it('says Update failed, keeping the raw reason behind Details until asked for', () => {
  const root = renderRow(REASON)
  expect(texts(root)).toContain('Update failed')
  expect(texts(root).some((text) => text.includes(REASON))).toBe(false)

  const details = root.find(
    (node) => node.type === 'Pressable' && node.props.accessibilityState?.expanded === false
  )
  act(() => details.props.onPress())

  expect(texts(root)).toContain('Update failed')
  expect(texts(root)).toContain(REASON)
  expect(details.props.accessibilityState).toEqual({ expanded: true })
})

it('offers no Details when the computer gave no reason', () => {
  const root = renderRow('')
  expect(texts(root)).toContain('Update failed')
  expect(root.findAll((node) => node.props.accessibilityState?.expanded !== undefined)).toEqual([])
})
