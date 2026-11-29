// @vitest-environment happy-dom
// The installed app shows the phone bar as the page in its WebView, so its keys are react-native-web
// Pressables in a DOM. Drive them with the keyboard and assistive clicks a browser would dispatch.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { NO_STICKY_MODIFIERS } from '../../key-input/terminal-sticky-modifiers'
import { createTerminalAccessoryRepeatController } from '../../key-input/terminal-accessory-repeat'
import { MobileSessionAccessoryKeys } from './MobileSessionAccessoryKeys'

// The page build's react-native; untyped here, so loaded by name.
vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
// The tablet row's Paste and ⋯ icons draw with SVG, which has nothing to do with these keys.
vi.mock('lucide-react-native', () => ({
  ClipboardPaste: () => null,
  Delete: () => null,
  Ellipsis: () => null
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
  vi.useRealTimers()
})

// Each write the terminal would receive. Like the real press, a hold sends at once and then repeats,
// and a tap after a hold on the same press sends nothing. With `repeating`, a hold runs the real
// repeat timer until the bar stops or cancels it.
function renderBar(variant: 'phoneBar' | 'row' = 'phoneBar', { repeating = false } = {}) {
  const sent: string[] = []
  const repeat = createTerminalAccessoryRepeatController<{ bytes: string }>()
  const send = async ({ bytes }: { bytes: string }) => {
    sent.push(bytes)
    return true
  }
  const fields: KeyRowFields = {
    customKeys: [],
    setDeleteKeyTarget: vi.fn<KeyRowFields['setDeleteKeyTarget']>(),
    canPaste: true,
    canSend: true,
    handleAccessoryKey: vi.fn<KeyRowFields['handleAccessoryKey']>(),
    stopAccessoryRepeat: vi.fn<KeyRowFields['stopAccessoryRepeat']>(() => repeat.stop()),
    cancelAccessoryRepeat: vi.fn<KeyRowFields['cancelAccessoryRepeat']>(() => repeat.cancel()),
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
        hold: (firstRepeatDelayMs) => {
          held = true
          if (repeating) {
            repeat.start(input, send, firstRepeatDelayMs)
          } else {
            sent.push(input.bytes)
          }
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
        variant,
        onMoreKeys: () => {}
      })
    )
  })
  return { sent, stopAccessoryRepeat: fields.stopAccessoryRepeat }
}

function key(label: string): HTMLElement {
  const found = container?.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  if (!found) {
    throw new Error(`no key labelled ${label}`)
  }
  return found
}

const keyboardClick = (target: HTMLElement) => {
  if (target.tagName === 'BUTTON') {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
  }
}

// Enter on a focused key, as a browser dispatches it: a native <button> also clicks on keydown, and
// again on each auto-repeated keydown while the key stays down.
function pressEnterKey(target: HTMLElement, autoRepeats = 0) {
  act(() => {
    target.focus()
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    keyboardClick(target)
    for (let index = 0; index < autoRepeats; index += 1) {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true })
      )
      keyboardClick(target)
    }
  })
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
  })
}

// Space on a focused key, as a browser dispatches it: a native <button> clicks after the keyup.
function pressSpaceKey(target: HTMLElement) {
  act(() => {
    target.focus()
    target.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
  })
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
    keyboardClick(target)
  })
}

const HELD_KEYS = [
  ['Arrow Up', '\x1b[A'],
  ['Arrow Down', '\x1b[B'],
  ['Backspace', '\x7f']
] as const

it.each(HELD_KEYS)('makes the held %s a button', (label) => {
  renderBar()
  expect(key(label).tagName).toBe('BUTTON')
})

it.each(HELD_KEYS)('sends %s once for a keyboard Space', (label, bytes) => {
  const { sent } = renderBar()
  pressSpaceKey(key(label))
  expect(sent).toEqual([bytes])
})

it.each(HELD_KEYS)('sends %s once for a keyboard Enter, auto-repeats included', (label, bytes) => {
  const { sent } = renderBar()
  pressEnterKey(key(label), 2)
  expect(sent).toEqual([bytes])
})

it.each(HELD_KEYS)(
  'sends %s once per assistive click, after a keyboard press too',
  async (label, bytes) => {
    const { sent } = renderBar()
    pressSpaceKey(key(label))
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    act(() => {
      key(label).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    })
    expect(sent).toEqual([bytes, bytes])
  }
)

it('keeps a keyboard press whole when an earlier release lands during it', async () => {
  const { sent } = renderBar()
  const arrow = key('Arrow Up')
  pressSpaceKey(arrow)
  act(() => {
    arrow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    keyboardClick(arrow)
  })
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  act(() => {
    arrow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true }))
    keyboardClick(arrow)
    arrow.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
  })
  expect(sent).toEqual(['\x1b[A', '\x1b[A'])
})

it('leaves the tablet row held keys as they were: unroled, one send per keyboard Enter', () => {
  const { sent } = renderBar('row')
  expect(key('Arrow Up').tagName).not.toBe('BUTTON')
  pressEnterKey(key('Arrow Up'))
  pressEnterKey(key('Backspace'))
  expect(sent).toEqual(['\x1b[A', '\x7f'])
})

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

it('hides the measuring copy of Enter from assistive tech', () => {
  renderBar()
  const hidden = [...(container?.querySelectorAll('[aria-hidden="true"]') ?? [])]
  expect(hidden.map((node) => node.textContent)).toEqual(['Enter'])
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
    'Paste from clipboard',
    'Arrow Up',
    'Arrow Down',
    'Backspace',
    'Enter',
    'More keys and actions'
  ]) {
    expect(key(label)).toBeTruthy()
  }
})

// A held key's repeats while time passes; each repeat's send settles before the next is timed.
async function holdFor(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 50) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
  }
}

function keyDown(target: HTMLElement, key: ' ' | 'Enter') {
  act(() => {
    target.focus()
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}

function outsideField(): HTMLInputElement {
  const field = document.createElement('input')
  document.body.append(field)
  return field
}

it('repeats a key held with Space until its release on the key', async () => {
  vi.useFakeTimers()
  const { sent } = renderBar('phoneBar', { repeating: true })
  const backspace = key('Backspace')
  keyDown(backspace, ' ')
  await holdFor(1000)
  const whileHeld = sent.length
  expect(whileHeld).toBeGreaterThan(5)
  act(() => {
    backspace.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
    keyboardClick(backspace)
  })
  await holdFor(1000)
  expect(sent).toHaveLength(whileHeld)
})

it.each(HELD_KEYS)(
  'stops repeating %s when focus moves off it before Space comes up',
  async (label) => {
    vi.useFakeTimers()
    const { sent } = renderBar('phoneBar', { repeating: true })
    const field = outsideField()
    keyDown(key(label), ' ')
    await holdFor(100)
    act(() => {
      field.focus()
    })
    act(() => {
      field.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
    })
    const atRelease = sent.length
    await holdFor(2000)
    expect(sent).toHaveLength(atRelease)
    field.remove()
  }
)

it('stops a Space hold whose release comes up outside the key', async () => {
  vi.useFakeTimers()
  const { sent } = renderBar('phoneBar', { repeating: true })
  keyDown(key('Backspace'), ' ')
  await holdFor(100)
  act(() => {
    document.body.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
  })
  const atRelease = sent.length
  await holdFor(2000)
  expect(sent).toHaveLength(atRelease)
})

it.each([' ', 'Enter'] as const)(
  'stops a keyboard hold (%j) when the window loses focus, release unseen',
  async (pressed) => {
    vi.useFakeTimers()
    const { sent } = renderBar('phoneBar', { repeating: true })
    keyDown(key('Backspace'), pressed)
    await holdFor(100)
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    const atBlur = sent.length
    await holdFor(2000)
    expect(sent).toHaveLength(atBlur)
  }
)

it('stops a tablet row Enter hold when the window loses focus', async () => {
  vi.useFakeTimers()
  const { sent } = renderBar('row', { repeating: true })
  keyDown(key('Backspace'), 'Enter')
  await holdFor(600)
  expect(sent.length).toBeGreaterThan(1)
  act(() => {
    window.dispatchEvent(new Event('blur'))
  })
  const atBlur = sent.length
  await holdFor(2000)
  expect(sent).toHaveLength(atBlur)
})

it('sends a key once again for a Space press after a hold lost its release', async () => {
  vi.useFakeTimers()
  const { sent } = renderBar('phoneBar', { repeating: true })
  const backspace = key('Backspace')
  const field = outsideField()
  keyDown(backspace, ' ')
  act(() => {
    field.focus()
    field.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
  })
  await holdFor(1000)
  sent.length = 0
  act(() => {
    backspace.focus()
    backspace.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
  })
  act(() => {
    backspace.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
    keyboardClick(backspace)
  })
  await holdFor(1000)
  expect(sent).toEqual(['\x7f'])
  field.remove()
})

it('leaves nothing listening for a release once a keyboard hold ends', async () => {
  vi.useFakeTimers()
  const { stopAccessoryRepeat } = renderBar('phoneBar', { repeating: true })
  pressSpaceKey(key('Backspace'))
  await holdFor(100)
  const stops = vi.mocked(stopAccessoryRepeat).mock.calls.length
  act(() => {
    window.dispatchEvent(new Event('blur'))
    document.body.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true }))
  })
  expect(vi.mocked(stopAccessoryRepeat).mock.calls.length).toBe(stops)
})
