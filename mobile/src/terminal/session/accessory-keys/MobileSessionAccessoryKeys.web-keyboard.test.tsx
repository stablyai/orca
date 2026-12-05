// @vitest-environment happy-dom
// The installed app shows the phone bar as the page in its WebView, so its keys are react-native-web
// Pressables in a DOM. Drive them with the keyboard and assistive clicks a browser would dispatch.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
// More rows on the same controller, as the phone bar and its ⋯ sheet share one session.
const others: { root: Root; container: HTMLElement }[] = []
afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  root = null
  container = null
  for (const other of others.splice(0)) {
    act(() => other.root.unmount())
    other.container.remove()
  }
  vi.useRealTimers()
})

// Each write the terminal would receive. Like the real press, a hold sends at once and then repeats,
// and a tap after a hold on the same press sends nothing. With `repeating`, a hold runs the real
// repeat timer until the bar stops or cancels it.
function renderBar(variant: 'phoneBar' | 'row' | 'sheet' = 'phoneBar', { repeating = false } = {}) {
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
            return repeat.start(input, send, firstRepeatDelayMs)
          }
          sent.push(input.bytes)
          return () => {}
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
  const mountRow = (rowVariant: typeof variant) => {
    const rowContainer = document.createElement('div')
    document.body.append(rowContainer)
    const rowRoot = createRoot(rowContainer)
    act(() => {
      rowRoot.render(
        createElement(MobileSessionAccessoryKeys, {
          controller,
          variant: rowVariant,
          onMoreKeys: () => {}
        })
      )
    })
    return { root: rowRoot, container: rowContainer }
  }
  ;({ root, container } = mountRow(variant))
  return {
    sent,
    /** Mounts another row on this controller and returns where its keys are. */
    alsoMount: (rowVariant: typeof variant) => {
      const other = mountRow(rowVariant)
      others.push(other)
      return other.container
    }
  }
}

function key(label: string, scope: ParentNode | null = container): HTMLElement {
  const found = scope?.querySelector<HTMLElement>(`[aria-label="${label}"]`)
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

// Lets a held key repeat while time passes; each repeat's send settles before the next is timed.
async function holdFor(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 50) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
  }
}

// Writes a hold sends in a stretch of time.
async function sendsOver(sent: string[], ms: number) {
  const before = sent.length
  await holdFor(ms)
  return sent.length - before
}

/** Dispatches a key event and returns whether nothing prevented its default. */
function keyEvent(
  target: EventTarget,
  type: 'keydown' | 'keyup',
  key: ' ' | 'Enter',
  repeat = false
): boolean {
  let allowed = true
  act(() => {
    allowed = target.dispatchEvent(
      new KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true })
    )
  })
  return allowed
}

function keyDown(target: HTMLElement, key: ' ' | 'Enter') {
  act(() => target.focus())
  keyEvent(target, 'keydown', key)
}

const keyUp = (target: EventTarget, key: ' ' | 'Enter') => keyEvent(target, 'keyup', key)

// Somewhere else on the page for focus to go, like the terminal's input.
function outsideField(): HTMLInputElement {
  const field = document.createElement('input')
  container?.append(field)
  return field
}

const blurWindow = () =>
  act(() => {
    window.dispatchEvent(new Event('blur'))
  })

// A mouse held on a key past the long press, as a finger's long press holds it (no key on the event).
async function mouseHold(target: HTMLElement) {
  act(() => {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  })
  await holdFor(600)
}
const mouseUp = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
  })
const mouseTap = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  })

// A finger touching down or lifting, with the fingers still down after it (each on what it
// touched), as a browser reports it.
type Down = [identifier: number, on: Element]
function finger(type: 'touchstart' | 'touchend', target: Element, id: number, down: Down[]) {
  const touchOf = ([identifier, on]: Down) => new Touch({ identifier, target: on })
  act(() => {
    target.dispatchEvent(
      new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        changedTouches: [touchOf([id, target])],
        touches: down.map(touchOf)
      })
    )
  })
}

// A keyboard hold whose release is lost: Space down on the key, then focus goes elsewhere.
async function abandonSpaceHold(target: HTMLElement) {
  keyDown(target, ' ')
  await holdFor(500)
  const field = outsideField()
  act(() => field.focus())
  return field
}

// Holds run the real repeat timer, on fake time. Each test names, in brackets, what it pins: the
// listener or branch whose removal turns it red, or [base] for behavior only main gets wrong.
describe('a keyboard hold', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('stops a Space hold when focus leaves the key, with no release at all [focusout]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    keyDown(key('Backspace'), ' ')
    await holdFor(100)
    act(() => outsideField().focus())
    expect(await sendsOver(sent, 2000)).toBe(0)
  })

  it.each([' ', 'Enter'] as const)(
    'stops a %j hold when the window loses focus, release unseen [window blur]',
    async (pressed) => {
      const { sent } = renderBar('phoneBar', { repeating: true })
      keyDown(key('Backspace'), pressed)
      await holdFor(100)
      blurWindow()
      expect(await sendsOver(sent, 2000)).toBe(0)
    }
  )

  it('stops a Space hold whose release comes up outside the key [release elsewhere]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    keyDown(key('Backspace'), ' ')
    await holdFor(100)
    keyUp(document.body, ' ')
    expect(await sendsOver(sent, 2000)).toBe(0)
  })

  it.each(['row', 'sheet'] as const)(
    'stops a %s Enter hold when the window loses focus [window blur]',
    async (variant) => {
      const { sent } = renderBar(variant, { repeating: true })
      keyDown(key('Backspace'), 'Enter')
      expect(await sendsOver(sent, 600)).toBeGreaterThan(1)
      blurWindow()
      expect(await sendsOver(sent, 2000)).toBe(0)
    }
  )

  it('takes a fresh Space tap once after a hold lost its release [base]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    await abandonSpaceHold(backspace)
    sent.length = 0
    pressSpaceKey(backspace)
    await holdFor(1000)
    expect(sent).toEqual(['\x7f'])
  })

  it('takes a fresh Enter once, auto-repeats included, after a hold lost its release [reset]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    await abandonSpaceHold(backspace)
    sent.length = 0
    pressEnterKey(backspace, 2)
    await holdFor(1000)
    expect(sent).toEqual(['\x7f'])
  })

  it('repeats a fresh Space hold after the lost one came up elsewhere [reset]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    const field = await abandonSpaceHold(backspace)
    keyUp(field, ' ')
    keyDown(backspace, ' ')
    expect(await sendsOver(sent, 1000)).toBeGreaterThan(5)
    keyUp(backspace, ' ')
    expect(await sendsOver(sent, 1000)).toBe(0)
  })

  it.each(['row', 'sheet'] as const)(
    'takes a fresh %s Enter tap once, and a fresh hold, after a hold lost its release [reset]',
    async (variant) => {
      const { sent } = renderBar(variant, { repeating: true })
      const backspace = key('Backspace')
      keyDown(backspace, 'Enter')
      await holdFor(500)
      blurWindow()
      sent.length = 0
      pressEnterKey(backspace)
      await holdFor(1000)
      expect(sent).toEqual(['\x7f'])
      keyDown(backspace, 'Enter')
      expect(await sendsOver(sent, 1000)).toBeGreaterThan(5)
      keyUp(backspace, 'Enter')
      expect(await sendsOver(sent, 1000)).toBe(0)
    }
  )

  it('never resumes an Enter hold whose key loses and regains focus mid-press [repeat keydown]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    keyDown(backspace, 'Enter')
    await holdFor(500)
    blurWindow()
    // Long enough for the lost press's own click suppression to have ended.
    await holdFor(100)
    sent.length = 0
    // Focus comes back while Enter is still down, and the key auto-repeats onto it.
    act(() => backspace.focus())
    for (let index = 0; index < 3; index += 1) {
      expect(keyEvent(backspace, 'keydown', 'Enter', true)).toBe(false)
      // Even if the page clicked the key for that auto-repeat anyway.
      act(() => keyboardClick(backspace))
    }
    await holdFor(1000)
    keyUp(backspace, 'Enter')
    await holdFor(1000)
    expect(sent).toEqual([])
  })

  it("never sends for a lost Space hold's own release back on its key [abandoned keyup]", async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    keyDown(backspace, ' ')
    await holdFor(500)
    blurWindow()
    await holdFor(100)
    sent.length = 0
    act(() => backspace.focus())
    expect(keyUp(backspace, ' ')).toBe(false)
    // Even if the page clicked the key for that release anyway.
    act(() => keyboardClick(backspace))
    await holdFor(1000)
    expect(sent).toEqual([])
  })

  it("leaves a lost hold's key events in the terminal's field alone [guard scope]", async () => {
    renderBar('phoneBar', { repeating: true })
    const field = await abandonSpaceHold(key('Backspace'))
    const reached: string[] = []
    const listen = (event: KeyboardEvent) => reached.push(`${event.type}:${event.repeat}`)
    document.addEventListener('keydown', listen)
    document.addEventListener('keyup', listen)
    try {
      expect(keyEvent(field, 'keydown', ' ', true)).toBe(true)
      expect(keyEvent(field, 'keyup', ' ')).toBe(true)
      expect(keyEvent(field, 'keydown', ' ')).toBe(true)
      expect(reached).toEqual(['keydown:true', 'keyup:false', 'keydown:false'])
    } finally {
      document.removeEventListener('keydown', listen)
      document.removeEventListener('keyup', listen)
    }
  })

  it.each(['row', 'sheet'] as const)(
    'sends nothing when a %s key whose hold an assistive click already used loses focus [reset send]',
    async (variant) => {
      const { sent } = renderBar(variant, { repeating: true })
      const backspace = key('Backspace')
      keyDown(backspace, 'Enter')
      await holdFor(500)
      // VoiceOver or Switch Control activates the key once while Enter is still down.
      act(() => {
        backspace.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
      })
      await holdFor(100)
      sent.length = 0
      act(() => outsideField().focus())
      await holdFor(1000)
      expect(sent).toEqual([])
    }
  )

  it("keeps another key's touch hold until its own lift when a reset ends its press [touch lift]", async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    const arrow = key('Arrow Up')
    // A touch that takes ↑ over from a keyboard press leaves react-native-web listening on ↑.
    keyDown(arrow, 'Enter')
    act(() => {
      arrow.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      arrow.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    })
    keyUp(document.body, 'Enter')
    // Past that press's own long-press timer, which react-native-web leaves running.
    await holdFor(500)
    keyDown(backspace, ' ')
    await holdFor(100)
    await mouseHold(arrow)
    sent.length = 0
    act(() => outsideField().focus())
    expect(await sendsOver(sent, 1000)).toBeGreaterThan(5)
    expect(sent.every((bytes) => bytes === '\x1b[A')).toBe(true)
    mouseUp(arrow)
    expect(await sendsOver(sent, 1000)).toBe(0)
  })

  it('keeps a lost hold lost when another key it reached is reset [reset marker]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    const arrow = key('Arrow Up')
    keyDown(backspace, ' ')
    await holdFor(500)
    // Space still down as focus reaches ↑; its auto-repeat presses ↑ there, until the window blurs.
    act(() => arrow.focus())
    keyEvent(arrow, 'keydown', ' ', true)
    await holdFor(100)
    blurWindow()
    sent.length = 0
    act(() => backspace.focus())
    keyEvent(backspace, 'keydown', ' ', true)
    act(() => keyboardClick(backspace))
    await holdFor(1000)
    expect(sent).toEqual([])
  })

  it.each([
    ['still held, released on its key', 'own'],
    ['still held, Enter up elsewhere', 'enter'],
    ['lost', 'lost']
  ] as const)(
    'keeps a touch hold repeating past a keyboard hold (%s) [repeat owner]',
    async (_state, release) => {
      const { sent } = renderBar('phoneBar', { repeating: true })
      const backspace = key('Backspace')
      keyDown(backspace, ' ')
      await holdFor(100)
      const arrow = key('Arrow Up')
      await mouseHold(arrow)
      sent.length = 0
      if (release === 'own') {
        keyUp(backspace, ' ')
      } else if (release === 'enter') {
        keyUp(document.body, 'Enter')
      } else {
        act(() => outsideField().focus())
      }
      expect(await sendsOver(sent, 1000)).toBeGreaterThan(5)
      expect(sent.every((bytes) => bytes === '\x1b[A')).toBe(true)
      mouseUp(arrow)
      expect(await sendsOver(sent, 1000)).toBe(0)
    }
  )

  it('keeps a ⋯ sheet touch hold repeating past a phone bar keyboard release [shared owner]', async () => {
    const { sent, alsoMount } = renderBar('phoneBar', { repeating: true })
    const sheet = alsoMount('sheet')
    const backspace = key('Backspace')
    keyDown(backspace, ' ')
    await holdFor(100)
    const sheetArrow = key('Arrow Left', sheet)
    await mouseHold(sheetArrow)
    sent.length = 0
    keyUp(backspace, ' ')
    expect(await sendsOver(sent, 1000)).toBeGreaterThan(5)
    expect(sent.every((bytes) => bytes === '\x1b[D')).toBe(true)
    mouseUp(sheetArrow)
    expect(await sendsOver(sent, 1000)).toBe(0)
  })

  it('stops a touch hold that took a key over when a stale keyboard release ends it [no record]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    keyDown(backspace, 'Enter')
    await holdFor(100)
    await mouseHold(backspace)
    expect(await sendsOver(sent, 500)).toBeGreaterThan(5)
    // react-native-web's Enter listener from the keyboard press ends the touch press; the finger's
    // own release then goes unheard, so this is the only stop it gets.
    keyUp(document.body, 'Enter')
    mouseUp(backspace)
    expect(await sendsOver(sent, 1000)).toBe(0)
  })

  it.each(['its own lift', 'the next touch without it, its lift missed'] as const)(
    "keeps a reset-ended touch hold through another finger's lift, until %s [touch contact]",
    async (end) => {
      const { sent } = renderBar('phoneBar', { repeating: true })
      const backspace = key('Backspace')
      const arrow = key('Arrow Up')
      // A touch that takes ↑ over from a keyboard press leaves react-native-web listening on ↑.
      keyDown(arrow, 'Enter')
      finger('touchstart', arrow, 1, [[1, arrow]])
      finger('touchend', arrow, 1, [])
      keyUp(document.body, 'Enter')
      // Past that press's own long-press timer, which react-native-web leaves running.
      await holdFor(500)
      keyDown(backspace, ' ')
      await holdFor(100)
      // Finger 1 holds ↑, the latest hold, when ⌫ loses focus and is reset.
      finger('touchstart', arrow, 1, [[1, arrow]])
      await holdFor(600)
      act(() => outsideField().focus())
      // Finger 2 taps elsewhere while finger 1 stays on ↑.
      finger('touchstart', document.body, 2, [
        [1, arrow],
        [2, document.body]
      ])
      finger('touchend', document.body, 2, [[1, arrow]])
      sent.length = 0
      expect(await sendsOver(sent, 1000)).toBeGreaterThan(5)
      expect(sent.every((bytes) => bytes === '\x1b[A')).toBe(true)
      if (end === 'its own lift') {
        finger('touchend', arrow, 1, [])
      } else {
        // Finger 1 came up where no event reached the page; finger 2's next touch shows it gone.
        finger('touchstart', document.body, 2, [[2, document.body]])
      }
      expect(await sendsOver(sent, 1000)).toBe(0)
      // react-native-web's touch tracking is page-wide: lift every finger, then send the mouse event
      // a browser follows touches with, before it takes mouse presses again in later tests.
      if (end !== 'its own lift') {
        finger('touchend', document.body, 2, [[1, arrow]])
        finger('touchend', arrow, 1, [])
      }
      act(() => {
        document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      })
    }
  )

  // ↑ gets react-native-web's leftover keyboard listener, ⌫ is held with Space, a finger holds ↑ as
  // the latest hold, and ⌫'s reset then ends ↑'s press.
  async function resetEndsTouchHold(owner: number) {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    const arrow = key('Arrow Up')
    keyDown(arrow, 'Enter')
    finger('touchstart', arrow, owner, [[owner, arrow]])
    finger('touchend', arrow, owner, [])
    keyUp(document.body, 'Enter')
    await holdFor(500)
    keyDown(backspace, ' ')
    await holdFor(100)
    finger('touchstart', arrow, owner, [[owner, arrow]])
    await holdFor(600)
    act(() => outsideField().focus())
    return { sent, arrow }
  }
  // Every finger up, then the mouse event a browser follows touches with (see above).
  const liftAll = () =>
    act(() => {
      document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })

  it('stops a reset-ended touch hold when its finger lifts, though another finger shares its folded id [touch contact]', async () => {
    // Fingers 101 and 121: react-native-web folds both identifiers to 1.
    const { sent, arrow } = await resetEndsTouchHold(101)
    finger('touchstart', document.body, 121, [
      [101, arrow],
      [121, document.body]
    ])
    expect(await sendsOver(sent, 500)).toBeGreaterThan(5)
    finger('touchend', arrow, 101, [[121, document.body]])
    expect(await sendsOver(sent, 1000)).toBe(0)
    finger('touchend', document.body, 121, [])
    liftAll()
  })

  it('leaves a newer hold alone when a reset-ended touch hold lifts [touch contact]', async () => {
    const { sent, arrow } = await resetEndsTouchHold(1)
    const down = key('Arrow Down')
    keyDown(down, 'Enter')
    finger('touchend', arrow, 1, [])
    sent.length = 0
    expect(await sendsOver(sent, 1000)).toBeGreaterThan(5)
    expect(sent.every((bytes) => bytes === '\x1b[B')).toBe(true)
    keyUp(down, 'Enter')
    expect(await sendsOver(sent, 1000)).toBe(0)
    liftAll()
  })

  it('takes a touch tap on a key still held from the keyboard [touch drop]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    keyDown(backspace, ' ')
    await holdFor(500)
    sent.length = 0
    mouseTap(backspace)
    await holdFor(1000)
    expect(sent).toEqual(['\x7f'])
  })

  it('takes a touch on a key whose keyboard hold was lost as a fresh press [base]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    await abandonSpaceHold(backspace)
    sent.length = 0
    mouseTap(backspace)
    await holdFor(1000)
    expect(sent).toEqual(['\x7f'])
  })

  it('takes one assistive click on a key whose lost hold the row then dropped [disarm]', async () => {
    const { sent } = renderBar('phoneBar', { repeating: true })
    const backspace = key('Backspace')
    await abandonSpaceHold(backspace)
    // A touch on the bar that is cancelled counts every key armed before it out.
    act(() => {
      backspace.parentElement?.dispatchEvent(new Event('touchcancel', { bubbles: true }))
    })
    await holdFor(100)
    sent.length = 0
    act(() => keyboardClick(backspace))
    await holdFor(1000)
    expect(sent).toEqual(['\x7f'])
  })

  it("lets no release from a bar that went stop a newer row's touch hold [retired row]", async () => {
    const { sent, alsoMount } = renderBar('phoneBar', { repeating: true })
    keyDown(key('Backspace'), ' ')
    await holdFor(100)
    act(() => root?.unmount())
    root = null
    const next = alsoMount('phoneBar')
    const arrow = key('Arrow Up', next)
    await mouseHold(arrow)
    sent.length = 0
    // Space coming up on a button is a release the gone bar's press still listens for.
    keyUp(key('Arrow Down', next), ' ')
    expect(await sendsOver(sent, 1000)).toBeGreaterThan(5)
    mouseUp(arrow)
    expect(await sendsOver(sent, 1000)).toBe(0)
  })
})
