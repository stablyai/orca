// @vitest-environment happy-dom
// A key's control can leave while the dock stays mounted: ⌫ refits between the bar and its open
// keys, a turn swaps the bar for the tablet row, the open keys close. react-native-web can still
// call a removed control's handlers afterwards, so each placed control retires exactly what it
// started. These drive the real Pressables, the real repeat timer and real bar widths.
import { Fragment, StrictMode, act, createElement, useEffect, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { NO_STICKY_MODIFIERS } from '../../key-input/terminal-sticky-modifiers'
import { createTerminalAccessoryRepeatController } from '../../key-input/terminal-accessory-repeat'
import {
  MobileSessionAccessoryKeys,
  type TerminalAccessoryKeysVariant
} from './MobileSessionAccessoryKeys'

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
type Input = { bytes: string }

const mounted: { root: Root; container: HTMLElement }[] = []
afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount())
    container.remove()
  }
  vi.useRealTimers()
})

/**
 * The session's sender as the controller builds it: one repeat per session, a cancel that makes
 * every press prepared before it undeliverable, and a tap after its own hold sending nothing.
 * `gate` holds deliveries back, as an input session that is still opening does.
 */
function session() {
  const sent: string[] = []
  const repeat = createTerminalAccessoryRepeatController<Input>()
  let revision = 0
  let gate: Promise<void> | null = null
  const fields: DockFields = {
    customKeys: [],
    setDeleteKeyTarget: vi.fn<DockFields['setDeleteKeyTarget']>(),
    setShowCustomKeyModal: vi.fn<DockFields['setShowCustomKeyModal']>(),
    canPaste: true,
    canSend: true,
    handleAccessoryKey: vi.fn<DockFields['handleAccessoryKey']>(),
    stopAccessoryRepeat: vi.fn<DockFields['stopAccessoryRepeat']>(() => repeat.stop()),
    cancelAccessoryRepeat: vi.fn<DockFields['cancelAccessoryRepeat']>(() => {
      revision += 1
      repeat.cancel()
    }),
    prepareAccessoryPress: vi.fn<DockFields['prepareAccessoryPress']>((input) => {
      const pressedRevision = revision
      const sender = async ({ bytes }: Input) => {
        if (gate) {
          await gate
        }
        if (revision !== pressedRevision) {
          return false
        }
        sent.push(bytes)
        return true
      }
      let holdStarted = false
      return {
        tap: () => (holdStarted ? Promise.resolve(false) : sender(input)),
        hold: (firstRepeatDelayMs) => {
          holdStarted = true
          return repeat.start(input, sender, firstRepeatDelayMs)
        }
      }
    }),
    handlePaste: vi.fn<DockFields['handlePaste']>(),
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
    activeHandle: 'term-1',
    activeHandleRef: { current: 'term-1' },
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
    isAttaching: false,
    isAttachmentBusy: false,
    terminalModes: new Map(),
    visibleBuiltInAccessoryKeys: [],
    attachImage: vi.fn<DockFields['attachImage']>(async () => {}),
    toggleDisplayMode: vi.fn<DockFields['toggleDisplayMode']>(async () => {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `fields` is annotated with, so type-checked against, every controller member the bar, the row and the open keys read; they read no other member.
  const controller = fields as MobileSessionController
  return {
    sent,
    fields,
    controller,
    /** Holds deliveries until the returned release runs. */
    holdDeliveries: () => {
      let open = () => {}
      gate = new Promise<void>((resolve) => {
        open = resolve
      })
      return () => {
        gate = null
        open()
      }
    }
  }
}

type DockProps = { variant: TerminalAccessoryKeysVariant; dockHeight?: number | null }

/** Mounts one dock instance on the session; `rerender` keeps that same instance. */
function mountDock(controller: MobileSessionController, props: DockProps, { strict = false } = {}) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  mounted.push({ root, container })
  const element = ({ variant, dockHeight = null }: DockProps) => {
    const dock = createElement(MobileSessionAccessoryKeys, {
      controller,
      variant,
      onMoreKeys: () => {},
      dockHeight,
      onCollapseDock: () => {}
    })
    return strict ? createElement(StrictMode, null, dock) : dock
  }
  act(() => root.render(element(props)))
  return {
    container,
    rerender: (next: DockProps) => act(() => root.render(element(next)))
  }
}

function key(label: string, scope: ParentNode): HTMLElement {
  const found = scope.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  if (!found) {
    throw new Error(`no key labelled ${label}`)
  }
  return found
}
const count = (label: string, scope: ParentNode) =>
  scope.querySelectorAll(`[aria-label="${label}"]`).length

// The props a host node's nearest component above it was rendered with: react-native-web
// measures layout, and runs a Pressable's long press, from there, out of a test DOM's reach.
function componentProp<T>(node: Element, name: string): T {
  const fiberKey = Object.keys(node).find((name) => name.startsWith('__reactFiber$'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: React stores each host node's fiber under this key; only memoizedProps and return are read.
  let fiber = (fiberKey ? (node as unknown as Record<string, unknown>)[fiberKey] : null) as {
    memoizedProps?: Record<string, unknown>
    return: unknown
  } | null
  while (fiber) {
    const value = fiber.memoizedProps?.[name]
    if (typeof value === 'function') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked to be a function; callers name the handler they read.
      return value as T
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fiber's return is its parent fiber or null.
    fiber = fiber.return as typeof fiber
  }
  throw new Error(`no ${name} above ${node.tagName}`)
}

type LayoutHandler = (event: { nativeEvent: { layout: { width: number; height: number } } }) => void
// Lays the bar out at a width, with Enter's word at 38 pt (a 54 pt key): ⌫ fits from 358 pt.
function layOut(scope: HTMLElement, barWidth: number) {
  const measure = scope.querySelector('[aria-hidden="true"]')!
  const barNode = key('Paste from clipboard', scope).parentElement!
  act(() => {
    componentProp<LayoutHandler>(
      measure,
      'onLayout'
    )({ nativeEvent: { layout: { width: 38, height: 0 } } })
    componentProp<LayoutHandler>(
      barNode,
      'onLayout'
    )({
      nativeEvent: { layout: { width: barWidth, height: 0 } }
    })
  })
}

const click = (target: HTMLElement, detail: 0 | 1) =>
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
  })
const keyboardClick = (target: HTMLElement) => {
  if (target.tagName === 'BUTTON') {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
  }
}
function keyEvent(
  target: EventTarget,
  type: 'keydown' | 'keyup',
  key: ' ' | 'Enter',
  repeat = false
) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent(type, { key, repeat, bubbles: true, cancelable: true }))
  })
}
function keyDown(target: HTMLElement, key: ' ' | 'Enter') {
  act(() => target.focus())
  keyEvent(target, 'keydown', key)
}
const mouseDown = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  })
const mouseUp = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
  })

async function holdFor(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 50) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50)
    })
  }
}
async function sendsOver(sent: string[], ms: number) {
  const before = sent.length
  await holdFor(ms)
  return sent.length - before
}

describe('a held key whose control leaves', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('ends an Enter hold through the clicks its <button> got, and nothing after [stop handle]', async () => {
    const { sent, controller, fields } = session()
    const dock = mountDock(controller, { variant: 'phoneBar' })
    const up = key('Arrow Up', dock.container)
    keyDown(up, 'Enter')
    act(() => keyboardClick(up))
    for (let index = 0; index < 3; index += 1) {
      keyEvent(up, 'keydown', 'Enter', true)
      act(() => keyboardClick(up))
    }
    expect(await sendsOver(sent, 600)).toBeGreaterThan(3)
    // A turn swaps the bar for the tablet row in the same dock.
    dock.rerender({ variant: 'row' })
    expect(await sendsOver(sent, 1000)).toBe(0)
    keyEvent(document.body, 'keyup', 'Enter')
    expect(await sendsOver(sent, 500)).toBe(0)
    expect(fields.cancelAccessoryRepeat).not.toHaveBeenCalled()
  })

  it('ends a long press whose control leaves, with no keyboard focus involved [stop handle]', async () => {
    const { sent, controller, fields } = session()
    const dock = mountDock(controller, { variant: 'phoneBar' })
    mouseDown(key('Arrow Down', dock.container))
    expect(await sendsOver(sent, 800)).toBeGreaterThan(3)
    dock.rerender({ variant: 'row' })
    expect(await sendsOver(sent, 1000)).toBe(0)
    expect(fields.cancelAccessoryRepeat).not.toHaveBeenCalled()
  })

  it("keeps the sheet's newer hold running when the bar's earlier hold retires [shared repeat]", async () => {
    const { sent, controller } = session()
    const bar = mountDock(controller, { variant: 'phoneBar' })
    // The ⋯ sheet is its own instance on the same session (MobileTerminalMoreKeysSheet's row).
    const sheet = mountDock(controller, { variant: 'sheet' })
    mouseDown(key('Arrow Up', bar.container))
    await holdFor(600)
    // One pointer can hold one control, so the sheet's hold comes from the keyboard.
    const down = key('Arrow Down', sheet.container)
    keyDown(down, 'Enter')
    await holdFor(600)
    sent.length = 0
    bar.rerender({ variant: 'row' })
    expect(await sendsOver(sent, 1000)).toBeGreaterThan(5)
    expect(new Set(sent)).toEqual(new Set(['\x1b[B']))
    keyEvent(down, 'keyup', 'Enter')
    expect(await sendsOver(sent, 1000)).toBe(0)
  })

  it("never lets a removed key's late keyup end the same key's next hold [fence]", async () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'phoneBar' })
    keyDown(key('Backspace', dock.container), 'Enter')
    await holdFor(200)
    // A turn and back: the bar's ⌫ is a new control for the same key.
    dock.rerender({ variant: 'row' })
    dock.rerender({ variant: 'phoneBar' })
    const backspace = key('Backspace', dock.container)
    // Held by pointer: any Enter or Space keyup also ends a keyboard-held control's own press.
    mouseDown(backspace)
    expect(await sendsOver(sent, 800)).toBeGreaterThan(3)
    // The first control's Enter comes up now; react-native-web's keyup listener for it is still there.
    keyEvent(document.body, 'keyup', 'Enter')
    expect(await sendsOver(sent, 600)).toBeGreaterThan(5)
    mouseUp(backspace)
    expect(await sendsOver(sent, 600)).toBe(0)
  })

  it('ignores every late handler of a removed control, its long press included [fence]', async () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'phoneBar' })
    const up = key('Arrow Up', dock.container)
    const late = {
      onLongPress: componentProp<() => void>(up, 'onLongPress'),
      onPress: componentProp<(event: unknown) => void>(up, 'onPress'),
      onPressIn: componentProp<(event: unknown) => void>(up, 'onPressIn'),
      onPressOut: componentProp<(event: unknown) => void>(up, 'onPressOut')
    }
    mouseDown(up)
    await holdFor(100)
    dock.rerender({ variant: 'row' })
    // As a long press timer cleared only after paint, a stale config or a leftover keyup would.
    act(() => {
      late.onLongPress()
      late.onPress({ type: 'click', nativeEvent: { detail: 1 } })
      late.onPress({ type: 'click', nativeEvent: { detail: 0 } })
      late.onPressIn({ type: 'keydown', nativeEvent: {} })
      late.onPressOut({ type: 'keyup', nativeEvent: {} })
    })
    expect(await sendsOver(sent, 1000)).toBe(0)
    // The row's own ↑ still repeats for a fresh long press.
    mouseDown(key('Arrow Up', dock.container))
    expect(await sendsOver(sent, 800)).toBeGreaterThan(3)
  })
})

describe('a press on a control that leaves and comes back', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it.each([
    ['Escape', '\x1b'],
    ['Tab', '\t']
  ])(
    'takes no %s click without a fresh press, and one assistive activation [arm]',
    (label, bytes) => {
      const { sent, controller } = session()
      const dock = mountDock(controller, { variant: 'row' })
      // Pressed and lifted with no click: the key moved out from under the finger first.
      mouseDown(key(label, dock.container))
      mouseUp(key(label, dock.container))
      dock.rerender({ variant: 'phoneBar' })
      expect(count(label, dock.container)).toBe(0)
      dock.rerender({ variant: 'row' })
      // A finger lifting over the key that came back: a click it never pressed.
      click(key(label, dock.container), 1)
      expect(sent).toEqual([])
      click(key(label, dock.container), 0)
      expect(sent).toEqual([bytes])
    }
  )

  it('takes no click after a long press, release and a move away and back [arm]', async () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'row' })
    const backspace = key('Backspace', dock.container)
    mouseDown(backspace)
    await holdFor(800)
    mouseUp(backspace)
    await holdFor(100)
    sent.length = 0
    dock.rerender({ variant: 'phoneBar' })
    dock.rerender({ variant: 'row' })
    click(key('Backspace', dock.container), 1)
    await holdFor(100)
    expect(sent).toEqual([])
  })
})

// The open keys' own close ends their keys' presses; these pin that it still does, as only ⌫
// can leave them while they stay open.
describe("a key in the bar's open keys whose control leaves", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it.each([
    ['Escape', '\x1b'],
    ['Tab', '\t']
  ])(
    'takes no %s click without a fresh press once the keys reopen [base, open keys]',
    (label, bytes) => {
      const { sent, controller } = session()
      const dock = mountDock(controller, { variant: 'phoneBar', dockHeight: 300 })
      mouseDown(key(label, dock.container))
      mouseUp(key(label, dock.container))
      dock.rerender({ variant: 'phoneBar', dockHeight: null })
      dock.rerender({ variant: 'phoneBar', dockHeight: 300 })
      click(key(label, dock.container), 1)
      expect(sent).toEqual([])
      click(key(label, dock.container), 0)
      expect(sent).toEqual([bytes])
    }
  )

  it("ends a removed key's keyboard press, so its next control takes an activation [base, open keys]", () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'phoneBar', dockHeight: 300 })
    keyDown(key('Escape', dock.container), 'Enter')
    expect(sent).toEqual(['\x1b'])
    dock.rerender({ variant: 'row' })
    dock.rerender({ variant: 'phoneBar', dockHeight: 300 })
    click(key('Escape', dock.container), 0)
    expect(sent).toEqual(['\x1b', '\x1b'])
  })

  // The open keys' own close already ends their keyboard presses; this pins that it still does.
  it("never lets a closed key's late keyup end a bar hold [base, open keys closing]", async () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'phoneBar', dockHeight: 300 })
    keyDown(key('Escape', dock.container), 'Enter')
    dock.rerender({ variant: 'phoneBar', dockHeight: null })
    const up = key('Arrow Up', dock.container)
    mouseDown(up)
    expect(await sendsOver(sent, 800)).toBeGreaterThan(3)
    // The closed Esc's Enter comes up now, through react-native-web's listener for it.
    keyEvent(document.body, 'keyup', 'Enter')
    expect(await sendsOver(sent, 600)).toBeGreaterThan(5)
    mouseUp(up)
    expect(await sendsOver(sent, 600)).toBe(0)
  })

  it("never lets a removed key's late keyup end its next control's hold [base, open keys]", async () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'phoneBar', dockHeight: 300 })
    keyDown(key('Escape', dock.container), 'Enter')
    dock.rerender({ variant: 'row' })
    dock.rerender({ variant: 'phoneBar', dockHeight: 300 })
    const left = key('Arrow Left', dock.container)
    mouseDown(left)
    expect(await sendsOver(sent, 800)).toBeGreaterThan(3)
    keyEvent(document.body, 'keyup', 'Enter')
    expect(await sendsOver(sent, 600)).toBeGreaterThan(5)
    mouseUp(left)
    expect(await sendsOver(sent, 600)).toBe(0)
  })
})

describe('⌫ moving between the bar and its open keys at real widths', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it("ends the moved key's keyboard press, so its new control's first activation sends [token]", async () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'phoneBar', dockHeight: 300 })
    layOut(dock.container, 375)
    expect(count('Backspace', dock.container)).toBe(1)
    keyDown(key('Backspace', dock.container), ' ')
    await holdFor(100)
    // Same bar keys, narrower bar: ⌫ moves into the open keys.
    layOut(dock.container, 320)
    expect(count('Backspace', dock.container)).toBe(1)
    await holdFor(100)
    sent.length = 0
    keyEvent(document.body, 'keyup', ' ')
    click(key('Backspace', dock.container), 0)
    await holdFor(100)
    expect(sent).toEqual(['\x7f'])
  })

  it('keeps the open keys from ending a bar ⌫ press after ⌫ came back in the same commit [ownership]', async () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'phoneBar', dockHeight: 300 })
    layOut(dock.container, 320)
    layOut(dock.container, 375)
    const backspace = key('Backspace', dock.container)
    keyDown(backspace, ' ')
    await holdFor(100)
    // The open keys close while the bar's ⌫ is still down.
    dock.rerender({ variant: 'phoneBar', dockHeight: null })
    sent.length = 0
    keyEvent(backspace, 'keyup', ' ')
    act(() => keyboardClick(backspace))
    await holdFor(100)
    expect(sent).toEqual([])
  })
})

describe('accepted input and typing across a control leaving', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('delivers an accepted tap still waiting on its session once [accepted tap]', async () => {
    const { sent, controller, holdDeliveries } = session()
    const dock = mountDock(controller, { variant: 'phoneBar' })
    const release = holdDeliveries()
    click(key('Arrow Up', dock.container), 0)
    dock.rerender({ variant: 'row' })
    await act(async () => {
      release()
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(sent).toEqual(['\x1b[A'])
  })

  it('leaves a focused field and its typing alone when a control leaves [typing]', async () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'phoneBar' })
    const field = document.createElement('input')
    document.body.append(field)
    act(() => field.focus())
    const typed: string[] = []
    field.addEventListener('keydown', (event) => typed.push(event.key))
    dock.rerender({ variant: 'row' })
    dock.rerender({ variant: 'phoneBar' })
    act(() => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    })
    expect(document.activeElement).toBe(field)
    expect(typed).toEqual(['a'])
    expect(sent).toEqual([])
    field.remove()
  })
})

describe('under StrictMode', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('keeps each control live after its replayed setup, then retires it when it leaves [lease]', async () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'phoneBar' }, { strict: true })
    click(key('Arrow Up', dock.container), 0)
    await holdFor(50)
    expect(sent).toEqual(['\x1b[A'])
    mouseDown(key('Arrow Down', dock.container))
    expect(await sendsOver(sent, 800)).toBeGreaterThan(3)
    dock.rerender({ variant: 'row' })
    expect(await sendsOver(sent, 1000)).toBe(0)
    click(key('Escape', dock.container), 0)
    await holdFor(50)
    expect(sent.at(-1)).toBe('\x1b')
  })
})

describe('a lift watch left on a key whose control leaves', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('is removed with that control, not when the dock goes [lift watch]', async () => {
    const { sent, controller } = session()
    const dock = mountDock(controller, { variant: 'phoneBar' })
    const added = vi.spyOn(document, 'addEventListener')
    const removed = vi.spyOn(document, 'removeEventListener')
    const backspace = key('Backspace', dock.container)
    const up = key('Arrow Up', dock.container)
    // A touch that takes ↑ over from a keyboard press leaves react-native-web listening on ↑; a
    // reset of ⌫'s lost Space hold then ends ↑'s pointer hold through it, and ↑ waits for its lift.
    keyDown(up, 'Enter')
    act(() => {
      up.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      up.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    })
    keyEvent(document.body, 'keyup', 'Enter')
    await holdFor(500)
    keyDown(backspace, ' ')
    await holdFor(100)
    mouseDown(up)
    await holdFor(600)
    added.mockClear()
    const field = document.createElement('input')
    document.body.append(field)
    act(() => field.focus())
    const watches = added.mock.calls
      .filter(([type, , options]) => type === 'touchstart' && options === true)
      .map(([, listener]) => listener)
    expect(watches).toHaveLength(1)
    expect(await sendsOver(sent, 300)).toBeGreaterThan(3)
    dock.rerender({ variant: 'row' })
    expect(removed).toHaveBeenCalledWith('touchstart', watches[0], true)
    expect(await sendsOver(sent, 1000)).toBe(0)
    field.remove()
  })
})

// Marks the removal commit's window: its layout cleanup runs with the removed controls', its
// passive cleanup with react-native-web's own (a Pressable's long press timer, a press reset).
function PhaseMarker({ log }: { log: string[] }) {
  useLayoutEffect(
    () => () => {
      log.push('layout cleanup')
    },
    [log]
  )
  useEffect(
    () => () => {
      log.push('passive cleanup')
    },
    [log]
  )
  return null
}
// Mounts in the removal commit, so its layout effect runs inside that window.
function LayoutProbe({ run }: { run: () => void }) {
  useLayoutEffect(run, [run])
  return null
}

/** A phone bar that a turn swaps for the tablet row, running `probe` inside the removal commit. */
function mountTurningBar(controller: MobileSessionController, log: string[]) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  mounted.push({ root, container })
  const element = (variant: TerminalAccessoryKeysVariant, probe: (() => void) | null) =>
    createElement(
      Fragment,
      null,
      createElement(MobileSessionAccessoryKeys, {
        controller,
        variant,
        onMoreKeys: () => {},
        dockHeight: null,
        onCollapseDock: () => {}
      }),
      probe ? createElement(LayoutProbe, { run: probe }) : createElement(PhaseMarker, { log })
    )
  act(() => root.render(element('phoneBar', null)))
  return {
    container,
    turn: (probe: () => void) => act(() => root.render(element('row', probe)))
  }
}

// A pointer press reaches onPressIn only after react-native-web's 50 ms press delay, and its
// long press at 450 ms. In between, ↑ is armed with its prepared sender, so its long press holds.
async function pressUpPastPressIn(controller: MobileSessionController, log: string[]) {
  const bar = mountTurningBar(controller, log)
  const up = key('Arrow Up', bar.container)
  // react-native-web clears this long press timer only in passive cleanup.
  const lateLongPress = componentProp<() => void>(up, 'onLongPress')
  mouseDown(up)
  await holdFor(100)
  return { bar, lateLongPress }
}

describe('the commit that removes a control, before passive cleanup', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  it('sends at once on that long press while ↑ is still placed [positive control]', async () => {
    const { sent, controller, fields } = session()
    const { lateLongPress } = await pressUpPastPressIn(controller, [])
    expect(fields.prepareAccessoryPress).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([])
    act(() => lateLongPress())
    expect(sent).toEqual(['\x1b[A'])
  })

  it("has already fenced the removed control's long press [layout retirement]", async () => {
    const { sent, controller, fields } = session()
    const log: string[] = []
    const { bar, lateLongPress } = await pressUpPastPressIn(controller, log)
    expect(fields.prepareAccessoryPress).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([])
    bar.turn(() => {
      const before = sent.length
      lateLongPress()
      log.push(`late long press sent ${String(sent.length - before)}`)
    })
    expect(log).toEqual(['layout cleanup', 'late long press sent 0', 'passive cleanup'])
    expect(await sendsOver(sent, 1000)).toBe(0)
  })

  it("has already stopped the removed control's repeat [layout retirement]", async () => {
    const { sent, controller, fields } = session()
    const log: string[] = []
    const prepare = fields.prepareAccessoryPress
    fields.prepareAccessoryPress = (input) => {
      const press = prepare(input)
      return {
        ...press,
        hold: (firstRepeatDelayMs) => {
          const stop = press.hold(firstRepeatDelayMs)
          return () => {
            log.push('hold stopped')
            stop()
          }
        }
      }
    }
    const bar = mountTurningBar(controller, log)
    mouseDown(key('Arrow Up', bar.container))
    expect(await sendsOver(sent, 800)).toBeGreaterThan(3)
    bar.turn(() => {
      log.push('probe')
    })
    expect(log.filter((event) => event !== 'layout cleanup')).toEqual([
      'hold stopped',
      'probe',
      'passive cleanup'
    ])
    expect(log.indexOf('layout cleanup')).toBeLessThan(log.indexOf('probe'))
    expect(await sendsOver(sent, 1000)).toBe(0)
  })
})
