// @vitest-environment happy-dom
// The phone bar's open keys are react-native-web Pressables in the installed app's WebView. Drive
// them with the keyboard, assistive clicks and touches a browser would dispatch.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import {
  NO_STICKY_MODIFIERS,
  type StickyModifiers
} from '../../key-input/terminal-sticky-modifiers'
import { applyMobileColorScheme } from '../../../theme/mobile-theme'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import { MobileSessionAccessoryKeys } from './MobileSessionAccessoryKeys'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, args?: Record<string, string>) =>
    fallback.replace(/{{(\w+)}}/g, (match, name) => args?.[name] ?? match)
}))
vi.mock('lucide-react-native', () => {
  const Icon = () => null
  return {
    Check: Icon,
    ClipboardPaste: Icon,
    Delete: Icon,
    Ellipsis: Icon,
    Image: Icon,
    Lock: Icon,
    Monitor: Icon,
    Paperclip: Icon,
    Plus: Icon
  }
})
vi.mock('./MobileSessionSmartKeys', () => ({ MobileSessionSmartKeys: () => null }))
vi.mock('../../../platform/haptics/haptics', () => ({ triggerMediumImpact: () => {} }))
// The bar decides whether ⌫ fits from its laid-out width, which a test DOM never measures.
const fit = vi.hoisted(() => ({ showDelete: true }))
vi.mock('./phone-bar-delete-fit', () => ({
  usePhoneBarDeleteFit: () => ({
    showDelete: fit.showDelete,
    onBarLayout: () => {},
    onEnterLayout: () => {}
  })
}))

type DockFields = Pick<
  MobileSessionController,
  | 'customKeys'
  | 'setDeleteKeyTarget'
  | 'setShowCustomKeyModal'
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
  | 'activeHandle'
  | 'activeHandleRef'
  | 'insets'
  | 'isAttaching'
  | 'isAttachmentBusy'
  | 'terminalModes'
  | 'visibleBuiltInAccessoryKeys'
  | 'attachImage'
  | 'toggleDisplayMode'
>
type DockKeys = MobileSessionController['dockKeys']

let root: Root | null = null
let container: HTMLElement | null = null
afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
  fit.showDelete = true
  applyMobileColorScheme('dark')
})

function renderDock(
  options: {
    canSend?: boolean
    modifiers?: StickyModifiers
    visible?: DockFields['visibleBuiltInAccessoryKeys']
  } = {}
) {
  const sent: string[] = []
  const events: string[] = []
  const fields: DockFields = {
    customKeys: [
      { id: 'deploy', label: 'deploy', bytes: 'make deploy\r', enter: false, visible: true }
    ],
    setDeleteKeyTarget: vi.fn<DockFields['setDeleteKeyTarget']>(),
    setShowCustomKeyModal: vi.fn<DockFields['setShowCustomKeyModal']>(() => {
      events.push('custom key dialog')
    }),
    canPaste: true,
    canSend: options.canSend ?? true,
    handleAccessoryKey: vi.fn<DockFields['handleAccessoryKey']>(),
    stopAccessoryRepeat: vi.fn<DockFields['stopAccessoryRepeat']>(),
    cancelAccessoryRepeat: vi.fn<DockFields['cancelAccessoryRepeat']>(),
    prepareAccessoryPress: vi.fn<DockFields['prepareAccessoryPress']>((input) => {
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
          return () => {}
        }
      }
    }),
    handlePaste: vi.fn<DockFields['handlePaste']>(),
    dockKeys: {
      modifiers: options.modifiers ?? NO_STICKY_MODIFIERS,
      tapModifier: vi.fn<DockKeys['tapModifier']>(),
      takeModifiers: vi.fn<DockKeys['takeModifiers']>(() => NO_STICKY_MODIFIERS),
      chordInput: vi.fn<DockKeys['chordInput']>(() => null),
      sendKey: vi.fn<DockKeys['sendKey']>(),
      interceptTypedCharacter: vi.fn<DockKeys['interceptTypedCharacter']>(() => false)
    },
    activeSessionTab: null,
    terminals: [],
    smartRailEnabled: false,
    activeHandle: 'term-1',
    activeHandleRef: { current: 'term-1' },
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
    isAttaching: false,
    isAttachmentBusy: false,
    terminalModes: new Map(),
    visibleBuiltInAccessoryKeys: options.visible ?? TERMINAL_ACCESSORY_KEY_DEFINITIONS,
    attachImage: vi.fn<DockFields['attachImage']>(async (_source, beforePick) => {
      beforePick?.()
      events.push('picker')
    }),
    toggleDisplayMode: vi.fn<DockFields['toggleDisplayMode']>(async () => {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `fields` is annotated with, so type-checked against, every controller member the bar and its open keys read; they read no other member.
  const controller = fields as MobileSessionController
  container = document.createElement('div')
  document.body.append(container)
  const mount = createRoot(container)
  root = mount
  const onCollapseDock = vi.fn(() => {
    events.push('collapse')
  })
  const render = (dockHeight: number | null) =>
    act(() => {
      mount.render(
        createElement(MobileSessionAccessoryKeys, {
          controller,
          variant: 'phoneBar',
          onMoreKeys: () => {},
          dockHeight,
          onCollapseDock
        })
      )
    })
  render(300)
  return { sent, events, fields, onCollapseDock, render }
}

const query = (selector: string) => [...(container?.querySelectorAll<HTMLElement>(selector) ?? [])]
function key(label: string, within?: HTMLElement): HTMLElement {
  const found = (within ?? container)?.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  if (!found) {
    throw new Error(`no key labelled ${label}`)
  }
  return found
}
const dock = () => key('More keys')
const customKey = () => query('button').find((node) => node.textContent === 'deploy')!
const assistiveClick = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
  })

function pressEnterKey(target: HTMLElement, autoRepeats = 0) {
  const click = () => target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
  act(() => {
    target.focus()
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    click()
    for (let index = 0; index < autoRepeats; index += 1) {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true })
      )
      click()
    }
  })
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
  })
}

function pressSpaceKey(target: HTMLElement) {
  act(() => {
    target.focus()
    target.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
  })
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
  })
}

const CHORDS = [
  ['Control C', '\x03'],
  ['Control D', '\x04'],
  ['Control Z', '\x1a'],
  ['Control R', '\x12'],
  ['Control A', '\x01'],
  ['Control E', '\x05'],
  ['Control W', '\x17'],
  ['Control U', '\x15'],
  ['Control L', '\x0c']
] as const

it('opens right after the bar as a labelled group, marking More expanded', () => {
  renderDock()
  const more = key('More keys and actions')
  expect(more.getAttribute('aria-expanded')).toBe('true')
  // Read next: the bar's last key comes before every open key in document order.
  expect(more.compareDocumentPosition(dock()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(dock().getAttribute('role')).toBe('group')
})

it('mounts nothing while closed', () => {
  const { render } = renderDock()
  render(null)
  expect(query('[aria-label="More keys"]')).toEqual([])
  expect(key('More keys and actions').getAttribute('aria-expanded')).toBe('false')
})

it('shows all nine Ctrl shortcuts in order, named by their chord', () => {
  renderDock()
  const labels = query('[aria-label^="Control "]').map((node) => node.getAttribute('aria-label'))
  expect(labels).toEqual(CHORDS.map(([label]) => label))
  expect(query('[aria-label^="Control "]').map((node) => node.textContent)).toEqual(
    CHORDS.map(([label]) => `Ctrl+${label.slice(-1)}`)
  )
})

it.each(CHORDS)(
  'sends %s as its own bytes, once per press, again when repeated',
  (label, bytes) => {
    const { sent } = renderDock()
    assistiveClick(key(label))
    pressSpaceKey(key(label))
    pressEnterKey(key(label), 2)
    expect(sent).toEqual([bytes, bytes, bytes])
  }
)

it('uses up a held Ctrl or Alt with a shortcut, sending the shortcut as it is', () => {
  const { sent, fields } = renderDock({ modifiers: { ctrl: 'off', alt: 'once', shift: 'off' } })
  assistiveClick(key('Control C'))
  expect(sent).toEqual(['\x03'])
  expect(fields.dockKeys.takeModifiers).toHaveBeenCalledTimes(1)
  expect(fields.dockKeys.chordInput).not.toHaveBeenCalledWith('ctrlC')
})

it('keeps the keys open while they send', () => {
  const { onCollapseDock } = renderDock()
  assistiveClick(key('Control C'))
  assistiveClick(key('Escape'))
  assistiveClick(key('F5'))
  assistiveClick(customKey())
  expect(onCollapseDock).not.toHaveBeenCalled()
  expect(dock()).toBeTruthy()
})

it.each([
  ['Arrow Left', '\x1b[D'],
  ['Arrow Right', '\x1b[C'],
  ['Forward delete', '\x1b[3~']
])('sends the held %s once for a keyboard Space or Enter', (label, bytes) => {
  const { sent } = renderDock()
  expect(key(label, dock()).tagName).toBe('BUTTON')
  pressSpaceKey(key(label, dock()))
  pressEnterKey(key(label, dock()), 2)
  expect(sent).toEqual([bytes, bytes])
})

// A key held from the keyboard whose release the page never hears: the window blurred, or focus
// moved on first. The bar's keyboard hold release ends it, so the key's next press still sends.
it.each([' ', 'Enter'])(
  'frees a shortcut whose %j release is lost, so its next tap sends',
  async (name) => {
    const { sent } = renderDock()
    const ctrlC = key('Control C', dock())
    act(() => {
      ctrlC.focus()
      ctrlC.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }))
    })
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    // The release lets go of the press after the click it may still bring.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    assistiveClick(ctrlC)
    expect(sent).toEqual(['\x03', '\x03'])
  }
)

it('frees a shortcut whose Space release lands elsewhere, sending nothing there', async () => {
  const { sent } = renderDock()
  const ctrlC = key('Control C', dock())
  const field = document.createElement('input')
  container?.append(field)
  act(() => {
    ctrlC.focus()
    ctrlC.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
  })
  act(() => {
    field.focus()
    field.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
  })
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  expect(sent).toEqual(['\x03'])
  assistiveClick(ctrlC)
  expect(sent).toEqual(['\x03', '\x03'])
})

it('drops the trailing Space click after a resize and accepts the next press', () => {
  const { sent } = renderDock()
  const ctrlC = key('Control C', dock())
  act(() => {
    ctrlC.focus()
    ctrlC.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
  })
  expect(sent).toEqual(['\x03'])

  const width = vi.spyOn(document.documentElement, 'clientWidth', 'get')
  width.mockReturnValue(document.documentElement.clientWidth + 100)
  try {
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(key('Control C', dock())).toBe(ctrlC)
    act(() => {
      ctrlC.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
      ctrlC.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    })
    expect(sent).toEqual(['\x03'])
    pressSpaceKey(ctrlC)
    expect(sent).toEqual(['\x03', '\x03'])
  } finally {
    width.mockRestore()
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
  }
})

it('sends the other keys with their sequences: Esc, Tab, Shift Tab, Home, F12', () => {
  const { sent } = renderDock()
  for (const label of ['Escape', 'Tab', 'Shift Tab', 'Home', 'Page up', 'F12', 'Space']) {
    assistiveClick(key(label, dock()))
  }
  expect(sent).toEqual(['\x1b', '\t', '\x1b[Z', '\x1b[H', '\x1b[5~', '\x1b[24~', ' '])
})

it('shows the other built-in keys as the key settings show and order them, the nine shortcuts always', () => {
  const byId = (id: string) => TERMINAL_ACCESSORY_KEY_DEFINITIONS.find((key) => key.id === id)!
  // Settings show Space before Del and hide ⇧Tab and every Ctrl shortcut.
  renderDock({ visible: ['escape', 'space', 'delete', 'enter'].map(byId) })
  const keys = [...dock().querySelectorAll('[aria-label]')].map((node) =>
    node.getAttribute('aria-label')
  )
  expect(keys.filter((label) => label === 'Shift Tab')).toHaveLength(1)
  expect(keys.indexOf('Space')).toBeLessThan(keys.indexOf('Forward delete'))
  expect(keys.indexOf('Arrow Right')).toBeLessThan(keys.indexOf('Space'))
  // The ⋯ sheet's own row always showed these, so they stay.
  for (const label of [
    'Escape',
    'Tab',
    'Control',
    'Alt',
    'Arrow Left',
    'Arrow Right',
    'Home',
    'F1'
  ]) {
    expect(keys).toContain(label)
  }
  expect(keys.filter((label) => label?.startsWith('Control '))).toHaveLength(9)
})

it('repeats none of the bar: Paste, ↑, ↓ and Enter stay only on the bar', () => {
  renderDock()
  for (const label of ['Paste from clipboard', 'Arrow Up', 'Arrow Down', 'Enter']) {
    expect(dock().querySelector(`[aria-label="${label}"]`)).toBeNull()
    expect(query(`[aria-label="${label}"]`)).toHaveLength(1)
  }
})

it.each([true, false])('shows exactly one ⌫ when the bar fits it: %s', (fits) => {
  fit.showDelete = fits
  renderDock()
  expect(query('[aria-label="Backspace"]')).toHaveLength(1)
  expect(dock().querySelector('[aria-label="Backspace"]') === null).toBe(fits)
})

it('sends the open keys’ ⌫ once for a keyboard press', () => {
  fit.showDelete = false
  const { sent } = renderDock()
  pressEnterKey(key('Backspace', dock()), 1)
  expect(sent).toEqual(['\x7f'])
})

it('says which Ctrl or Alt is held for one key and which is locked', () => {
  renderDock({ modifiers: { ctrl: 'once', alt: 'locked', shift: 'off' } })
  expect(key('Control, For the next key', dock())).toBeTruthy()
  expect(key('Alt, Locked', dock())).toBeTruthy()
})

it('latches Ctrl and Alt from the open keys', () => {
  const { fields } = renderDock()
  assistiveClick(key('Control', dock()))
  assistiveClick(key('Alt', dock()))
  expect(fields.dockKeys.tapModifier).toHaveBeenNthCalledWith(1, 'ctrl')
  expect(fields.dockKeys.tapModifier).toHaveBeenNthCalledWith(2, 'alt')
})

it('disables sending while disconnected, More and Add still work', () => {
  const { sent } = renderDock({ canSend: false })
  assistiveClick(key('Control C'))
  assistiveClick(key('Arrow Left', dock()))
  expect(sent).toEqual([])
  expect(key('Control C').getAttribute('aria-disabled')).toBe('true')
  expect(key('Photo').getAttribute('aria-disabled')).toBe('true')
  expect(key('More keys and actions').getAttribute('aria-disabled')).toBeNull()
  expect(key('Add custom key').getAttribute('aria-disabled')).toBeNull()
})

it('closes before it opens a picker or the custom key dialog', () => {
  const { events } = renderDock()
  assistiveClick(key('Photo'))
  assistiveClick(key('File'))
  assistiveClick(key('Add custom key'))
  expect(events).toEqual([
    'collapse',
    'picker',
    'collapse',
    'picker',
    'collapse',
    'custom key dialog'
  ])
})

it('opens no picker for a terminal that is no longer the active one', () => {
  const { fields, onCollapseDock } = renderDock()
  fields.activeHandleRef.current = 'term-2'
  assistiveClick(key('Photo'))
  expect(onCollapseDock).not.toHaveBeenCalled()
  expect(fields.attachImage).not.toHaveBeenCalled()
})

it('switches Desktop width in place, keeping the keys open', () => {
  const { fields, onCollapseDock } = renderDock()
  const width = key('Desktop width')
  expect(width.getAttribute('role')).toBe('switch')
  // A terminal shown at phone width until switched.
  expect(width.getAttribute('aria-checked')).toBe('false')
  assistiveClick(width)
  expect(fields.toggleDisplayMode).toHaveBeenCalledWith('term-1')
  expect(onCollapseDock).not.toHaveBeenCalled()
})

it('hands focus back to More when it closes with focus inside', () => {
  const { render } = renderDock()
  act(() => key('Control C').focus())
  render(null)
  expect(document.activeElement).toBe(key('More keys and actions'))
})

it('leaves the typing focus where it is when it closes', () => {
  const { render } = renderDock()
  const field = document.createElement('input')
  document.body.append(field)
  field.focus()
  render(null)
  expect(document.activeElement).toBe(field)
  field.remove()
})

it('keeps its drags from opening the tabs sidebar', () => {
  renderDock()
  expect(dock().hasAttribute('data-hands-sidebar-swipes')).toBe(true)
})

it('cancels a press when the finger scrolls the keys, sending nothing', () => {
  const { sent, fields } = renderDock()
  const target = key('Control C')
  const touch = (type: string, y: number) =>
    act(() => {
      const point = { identifier: 0, target, pageX: 10, pageY: y, clientX: 10, clientY: y }
      const event = new Event(type, { bubbles: true, cancelable: true })
      const touches = type === 'touchend' ? [] : [{ ...point, screenX: 10, screenY: y, force: 1 }]
      Object.assign(event, { touches, targetTouches: touches, changedTouches: [point] })
      target.dispatchEvent(event)
    })
  touch('touchstart', 100)
  touch('touchmove', 60)
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  })
  expect(sent).toEqual([])
  expect(fields.cancelAccessoryRepeat).toHaveBeenCalled()
})

it('cancels a held arrow when the keys scroll under the finger, sending nothing more', () => {
  const { sent, fields } = renderDock()
  const target = key('Arrow Left', dock())
  const scroller = dock().lastElementChild
  if (!(scroller instanceof HTMLElement)) {
    throw new Error('no scroller in the open keys')
  }
  act(() => {
    const event = new Event('touchstart', { bubbles: true })
    const point = { identifier: 0, target, pageX: 10, pageY: 100, clientX: 10, clientY: 100 }
    Object.assign(event, { touches: [point], targetTouches: [point], changedTouches: [point] })
    target.dispatchEvent(event)
  })
  act(() => {
    scroller.scrollTop = 40
    scroller.dispatchEvent(new Event('scroll', { bubbles: false }))
  })
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  })
  expect(sent).toEqual([])
  expect(fields.cancelAccessoryRepeat).toHaveBeenCalled()
})

it('repaints for a theme change while open', () => {
  renderDock()
  const look = () => getComputedStyle(dock()).backgroundColor + dock().className
  const dark = look()
  act(() => applyMobileColorScheme('light'))
  expect(look()).not.toBe(dark)
  expect(dock()).toBeTruthy()
})
