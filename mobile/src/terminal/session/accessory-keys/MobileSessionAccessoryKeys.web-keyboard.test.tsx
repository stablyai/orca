// @vitest-environment happy-dom
// The installed app shows the phone bar as the page in its WebView, so its keys are react-native-web
// Pressables in a DOM. Drive them with the keyboard and assistive clicks a browser would dispatch.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { NO_STICKY_MODIFIERS } from '../../key-input/terminal-sticky-modifiers'
import { MobileSessionAccessoryKeys } from './MobileSessionAccessoryKeys'

// The page build's react-native; untyped here, so loaded by name.
vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
// Agent icons load images; Smart Rail stays off here.
vi.mock('./MobileSessionSmartKeys', () => ({ MobileSessionSmartKeys: () => null }))

// Every controller field the key row reads, typed as the controller types it.
type KeyRowFields = Pick<
  MobileSessionController,
  | 'customKeys'
  | 'setDeleteKeyTarget'
  | 'canPaste'
  | 'canSend'
  | 'handleAccessoryKey'
  | 'stopAccessoryRepeat'
  | 'cancelAccessoryRepeat'
  | 'prepareAccessoryPress'
  | 'handlePaste'
  | 'dockKeys'
  | 'activeSessionTab'
  | 'terminals'
  | 'smartRailEnabled'
  | 'activeHandleRef'
>
type DockKeys = MobileSessionController['dockKeys']

let root: Root | null = null
let container: HTMLElement | null = null
afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
})

// Each write the terminal would receive. Like the real press, a hold sends at once and then repeats,
// and a tap after a hold on the same press sends nothing.
function renderBar() {
  const sent: string[] = []
  const fields: KeyRowFields = {
    customKeys: [],
    setDeleteKeyTarget: vi.fn<KeyRowFields['setDeleteKeyTarget']>(),
    canPaste: true,
    canSend: true,
    handleAccessoryKey: vi.fn<KeyRowFields['handleAccessoryKey']>(),
    stopAccessoryRepeat: vi.fn<KeyRowFields['stopAccessoryRepeat']>(),
    cancelAccessoryRepeat: vi.fn<KeyRowFields['cancelAccessoryRepeat']>(),
    prepareAccessoryPress: vi.fn<KeyRowFields['prepareAccessoryPress']>((input) => {
      let held = false
      return {
        tap: async () => {
          if (held) {
            return false
          }
          sent.push(input.bytes)
          return true
        },
        hold: () => {
          held = true
          sent.push(input.bytes)
        }
      }
    }),
    handlePaste: vi.fn<KeyRowFields['handlePaste']>(),
    dockKeys: {
      modifiers: NO_STICKY_MODIFIERS,
      tapModifier: vi.fn<DockKeys['tapModifier']>(),
      takeModifiers: vi.fn<DockKeys['takeModifiers']>(() => NO_STICKY_MODIFIERS),
      chordInput: vi.fn<DockKeys['chordInput']>(() => null),
      sendKey: vi.fn<DockKeys['sendKey']>(),
      interceptTypedCharacter: vi.fn<DockKeys['interceptTypedCharacter']>(() => false)
    },
    activeSessionTab: null,
    terminals: [],
    smartRailEnabled: false,
    activeHandleRef: { current: 'term-1' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `fields` is annotated with, so type-checked against, every controller member MobileSessionAccessoryKeys reads (its destructure plus activeHandleRef); it reads no other member.
  const controller = fields as MobileSessionController
  container = document.createElement('div')
  document.body.append(container)
  const mount = createRoot(container)
  root = mount
  act(() => {
    mount.render(
      createElement(MobileSessionAccessoryKeys, {
        controller,
        variant: 'phoneBar',
        onMoreKeys: () => {}
      })
    )
  })
  return { sent }
}

function key(label: string): HTMLElement {
  const found = container?.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  if (!found) {
    throw new Error(`no key labelled ${label}`)
  }
  return found
}

// Enter on a focused key, as a browser dispatches it: a native <button> also clicks on keydown.
function pressEnterKey(target: HTMLElement) {
  act(() => {
    target.focus()
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    if (target.tagName === 'BUTTON') {
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    }
  })
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
  })
}

it('sends a keyboard-pressed arrow once', () => {
  const { sent } = renderBar()
  pressEnterKey(key('Arrow Up'))
  expect(sent).toEqual(['\x1b[A'])
})

it('sends a keyboard-pressed ⌫ once', () => {
  const { sent } = renderBar()
  pressEnterKey(key('Backspace'))
  expect(sent).toEqual(['\x7f'])
})

it('hides the measuring copies of the bar words from assistive tech', () => {
  renderBar()
  const hidden = [...(container?.querySelectorAll('[aria-hidden="true"]') ?? [])]
  expect(hidden.map((node) => node.textContent)).toEqual(['Paste', 'Enter', 'More'])
})

it('sends the toolbar Enter once from the keyboard', () => {
  const { sent } = renderBar()
  pressEnterKey(key('Enter'))
  expect(sent).toEqual(['\r'])
})

it('sends an assistive-tech activation of an arrow once', () => {
  const { sent } = renderBar()
  act(() => {
    key('Arrow Down').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
  })
  expect(sent).toEqual(['\x1b[B'])
})

it('keeps every bar key named for assistive tech', () => {
  renderBar()
  for (const label of [
    'Arrow Up',
    'Arrow Down',
    'Paste from clipboard',
    'Backspace',
    'Enter',
    'More keys and actions'
  ]) {
    expect(key(label)).toBeTruthy()
  }
})
