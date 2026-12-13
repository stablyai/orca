import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalModes } from '../../webview/terminal-webview-contract'
import type { TerminalInputHistoryEntry } from '../../history/terminal-input-history'
import { MobileTerminalHistorySheet } from './MobileTerminalHistorySheet'
import {
  isActiveTerminalBracketedPaste,
  sendTerminalHistoryText,
  type TerminalHistorySendController
} from './send-terminal-history-text'

let mockEntries: TerminalInputHistoryEntry[] = []

vi.mock('react-native', () => ({
  Platform: {
    OS: 'ios',
    select: (options: Record<string, unknown>) => options.ios ?? options.default
  },
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))

vi.mock('lucide-react-native', () => ({
  FileClock: 'FileClock',
  Trash2: 'Trash2'
}))

vi.mock('../../history/terminal-input-history', () => ({
  useTerminalInputHistory: () => mockEntries,
  removeTerminalInputHistoryEntry: vi.fn(async () => {}),
  clearTerminalInputHistory: vi.fn(async () => {})
}))

vi.mock('../../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: (props: {
    visible: boolean
    onClose: () => void
    onAfterClose?: () => void
    dragContentToDismiss?: boolean
    scrollResetKey?: string | null
    children: ReactNode
  }) => createElement('BottomDrawer', props, props.visible ? props.children : null)
}))

vi.mock('../../../components/list/SwipeRowActions', () => ({
  SwipeRowActions: ({
    children
  }: {
    children: (guardPress: (fn: () => void) => () => void) => ReactNode
  }) => children((fn) => fn)
}))

vi.mock('../../../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children: ReactNode }) => createElement('ListGroup', null, children),
  ListRow: (props: Record<string, unknown>) => createElement('ListRow', props)
}))

vi.mock('../../../components/nav-bar/SheetHeader', () => ({
  SheetHeader: (props: Record<string, unknown>) => createElement('SheetHeader', props)
}))

vi.mock('../../../components/feedback/MobileStateView', () => ({
  MobileStateView: (props: Record<string, unknown>) => createElement('MobileStateView', props)
}))

vi.mock('../../../components/sheets/SheetPrimaryButton', () => ({
  SheetPrimaryButton: (props: Record<string, unknown>) => createElement('SheetPrimaryButton', props)
}))

vi.mock('../../../components/sheets/SheetSecondaryButton', () => ({
  SheetSecondaryButton: (props: Record<string, unknown>) =>
    createElement('SheetSecondaryButton', props)
}))

vi.mock('../../../platform/keyboard/keyboard-persisting-taps', () => ({
  useKeyboardPersistingTaps: () => () => {}
}))

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  mockEntries = []
})

function makeModes(bracketedPasteMode: boolean): TerminalModes {
  return {
    bracketedPasteMode,
    altScreen: false,
    mouseTrackingMode: 'none',
    sgrMouseMode: false,
    sgrMousePixelsMode: false,
    applicationCursorKeysMode: false,
    kittyKeyboardFlags: 0,
    modifyOtherKeys: 0
  }
}

function makeController(bracketedPasteMode: boolean | 'unknown', activeHandle = 'term-1') {
  const modes = new Map<string, TerminalModes>()
  if (bracketedPasteMode !== 'unknown') {
    modes.set(activeHandle, makeModes(bracketedPasteMode))
  }
  const pasted: string[] = []
  const toasts: Parameters<TerminalHistorySendController['showToast']>[0][] = []
  const controller: TerminalHistorySendController = {
    activeHandle,
    canSend: true,
    ptyModesRef: { current: modes },
    handlePaste: vi.fn<TerminalHistorySendController['handlePaste']>(async (text?: string) => {
      if (text !== undefined) {
        pasted.push(text)
      }
    }),
    showToast: vi.fn<TerminalHistorySendController['showToast']>((toast) => {
      toasts.push(toast)
    })
  }
  return { controller, modes, pasted, toasts }
}

function drawerProps(renderer: ReactTestRenderer) {
  return renderer.root.find((node) => String(node.type) === 'BottomDrawer').props
}

function textContent(renderer: ReactTestRenderer): string[] {
  return renderer.root
    .findAll((node) => String(node.type) === 'Text')
    .map((node) => node.children.map((child) => (typeof child === 'string' ? child : '')).join(''))
}

function renderSheet(controller: TerminalHistorySendController) {
  const onClose = vi.fn()
  const propsFor = (visible: boolean) => ({
    visible,
    activeHandle: controller.activeHandle,
    canSend: controller.canSend,
    isBracketedPaste: () => isActiveTerminalBracketedPaste(controller),
    onClose,
    onSend: (text: string, options?: { readonly confirmedUnbracketedHandle?: string | null }) =>
      sendTerminalHistoryText(controller, text, options)
  })
  act(() => {
    tree = create(createElement(MobileTerminalHistorySheet, propsFor(true)))
  })
  return {
    renderer: tree!,
    onClose,
    rerender: (visible: boolean) =>
      act(() => tree!.update(createElement(MobileTerminalHistorySheet, propsFor(visible))))
  }
}

describe('MobileTerminalHistorySheet unbracketed multiline guard', () => {
  it.each([false, 'unknown'] as const)(
    'holds multiline replay for full-text review when bracketedPasteMode is %s',
    (mode) => {
      const entryText = 'echo line-1\r\necho line-2\recho unseen-line-3\n'
      mockEntries = [{ id: '1', text: entryText, source: 'chat', at: 1_700_000_000_000 }]
      const { controller, pasted } = makeController(mode)
      const { renderer, onClose } = renderSheet(controller)

      const firstRow = renderer.root.findAll((node) => String(node.type) === 'ListRow')[0]
      act(() => firstRow.props.onPress())

      expect(onClose).not.toHaveBeenCalled()
      expect(pasted).toEqual([])
      expect(textContent(renderer)).toContain('echo line-1\necho line-2\necho unseen-line-3\n')

      // Cancel returns to the list without sending; re-tapping and confirming delivers the exact text.
      act(() =>
        renderer.root.find((node) => String(node.type) === 'SheetSecondaryButton').props.onPress()
      )
      expect(pasted).toEqual([])

      const rowAgain = renderer.root.findAll((node) => String(node.type) === 'ListRow')[0]
      act(() => rowAgain.props.onPress())
      act(() =>
        renderer.root.find((node) => String(node.type) === 'SheetPrimaryButton').props.onPress()
      )
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(pasted).toEqual([])

      act(() => drawerProps(renderer).onAfterClose())
      expect(pasted).toEqual([entryText])
    }
  )

  it('cancels without sending on dismiss and resets stale confirm state when reopened mid-close', () => {
    mockEntries = [{ id: '1', text: 'echo 1\necho 2', source: 'chat', at: 1_700_000_000_000 }]
    const { controller, pasted } = makeController(false)
    const { renderer, rerender } = renderSheet(controller)

    act(() => renderer.root.findAll((node) => String(node.type) === 'ListRow')[0].props.onPress())
    act(() => drawerProps(renderer).onClose())
    // Reopen before onAfterClose runs -> must return to list, not stale confirm view.
    rerender(false)
    rerender(true)
    expect(renderer.root.findAll((node) => String(node.type) === 'SheetPrimaryButton')).toEqual([])

    act(() => drawerProps(renderer).onAfterClose())
    expect(pasted).toEqual([])
  })

  it('sends single-line and bracketed multiline entries in one tap, blocking if bracketed paste drops mid-close', () => {
    mockEntries = [
      { id: '1', text: 'git status', source: 'dictation', at: 1_700_000_000_000 },
      { id: '2', text: 'echo 1\necho 2', source: 'chat', at: 1_700_000_000_000 }
    ]
    const { controller, modes, pasted, toasts } = makeController(false)
    const { renderer, onClose } = renderSheet(controller)

    // Single-line on unbracketed terminal sends immediately.
    act(() => renderer.root.findAll((node) => String(node.type) === 'ListRow')[0].props.onPress())
    expect(onClose).toHaveBeenCalledTimes(1)
    act(() => drawerProps(renderer).onAfterClose())
    expect(pasted).toEqual(['git status'])

    // Multiline on bracketed terminal sends in one tap, unless bracketed paste turns off mid-close.
    modes.set('term-1', makeModes(true))
    act(() => renderer.root.findAll((node) => String(node.type) === 'ListRow')[1].props.onPress())
    expect(onClose).toHaveBeenCalledTimes(2)
    modes.set('term-1', makeModes(false))
    act(() => drawerProps(renderer).onAfterClose())
    expect(pasted).toEqual(['git status'])
    expect(toasts).toHaveLength(1)
  })
})
