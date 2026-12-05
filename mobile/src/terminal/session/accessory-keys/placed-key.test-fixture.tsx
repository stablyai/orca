// Shared harness for the placed-key gate tests: a controller stub on the real repeat controller
// and the real accessory sender, and the real dock, toolbar, D-pad and open keys on
// react-native-web. Each test file mocks the modules these need (see any placed-key-*.web.test).
import { Fragment, StrictMode, act, createElement, useEffect, useLayoutEffect } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { vi } from 'vitest'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { NO_STICKY_MODIFIERS } from '../../key-input/terminal-sticky-modifiers'
import {
  createTerminalAccessoryRepeatController,
  createTerminalAccessoryRepeatSender
} from '../../key-input/terminal-accessory-repeat'
import {
  MobileSessionAccessoryKeys,
  type TerminalAccessoryKeysVariant
} from './MobileSessionAccessoryKeys'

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
  | 'toolbarItemIds'
>
type DockKeys = MobileSessionController['dockKeys']
type Input = { bytes: string }
/** One delivery: `press` is the prepared press (H-ID `#n`) that sent it. */
export type Delivery = { press: number; bytes: string }
/** A parked send's recheck after the live input's await, whatever it decided. */
export type Recheck = Delivery & { current: boolean }

/** Every phase event a gate orders: sends, probes, passive markers and global cancels. */
export const phases: string[] = []

/**
 * The session as the controller builds it (`use-mobile-session-accessory-selection.ts`): one
 * repeat per session, a cancel that makes every press prepared before it undeliverable, and a
 * sender gated at send time and rechecked after the live input's await (H-TX). Each prepared
 * press is numbered, so equal bytes from different presses stay apart (H-ID).
 */
export function session(items: string[] = ['ctrl', 'escape', 'tab', 'backspace', 'dpad']) {
  const delivered: Delivery[] = []
  const rechecked: Recheck[] = []
  const real = createTerminalAccessoryRepeatController<Input>()
  // Mirrors the controller's generation: a start makes its press live; a stop or cancel, or the
  // stop of the live start only, ends it.
  let liveStart: number | null = null
  let starts = 0
  const repeat = {
    start: (input: Input, send: (input: Input) => Promise<boolean>, delay?: number) => {
      starts += 1
      const id = starts
      liveStart = id
      const stop = real.start(input, send, delay)
      return () => {
        if (liveStart === id) {
          liveStart = null
        }
        stop()
      }
    },
    stop: () => {
      liveStart = null
      real.stop()
    },
    cancel: () => {
      liveStart = null
      real.cancel()
    }
  }
  let revision = 0
  let prepared = 0
  const deferred: (() => void)[] = []
  let deferredBytes: string | null = null
  const activeHandleRef = { current: 'term-1' }
  // H-TX in its exact order: gate, await the live input, recheck the passed gate, deliver.
  const transport =
    (press: number) =>
    async (input: Input, targetHandle: string, isDeliveryTargetCurrent: () => boolean) => {
      if (targetHandle !== activeHandleRef.current || !isDeliveryTargetCurrent()) {
        return false
      }
      if (deferredBytes === input.bytes) {
        await new Promise<void>((resolve) => deferred.push(resolve))
        // The gate is pure, so recording its answer here leaves the decision below unchanged.
        rechecked.push({ press, bytes: input.bytes, current: isDeliveryTargetCurrent() })
      }
      if (!isDeliveryTargetCurrent()) {
        return false
      }
      delivered.push({ press, bytes: input.bytes })
      phases.push(`send #${String(press)}`)
      return true
    }
  const cancelAccessoryRepeat = vi.fn<DockFields['cancelAccessoryRepeat']>(() => {
    phases.push('global cancel')
    revision += 1
    repeat.cancel()
  })
  const fields: DockFields = {
    customKeys: [],
    setDeleteKeyTarget: vi.fn<DockFields['setDeleteKeyTarget']>(),
    setShowCustomKeyModal: vi.fn<DockFields['setShowCustomKeyModal']>(),
    canPaste: true,
    canSend: true,
    handleAccessoryKey: vi.fn<DockFields['handleAccessoryKey']>(async () => false),
    stopAccessoryRepeat: vi.fn<DockFields['stopAccessoryRepeat']>(() => repeat.stop()),
    cancelAccessoryRepeat,
    prepareAccessoryPress: vi.fn<DockFields['prepareAccessoryPress']>((input) => {
      prepared += 1
      const press = prepared
      const pressedRevision = revision
      const sender = createTerminalAccessoryRepeatSender<Input>(
        activeHandleRef.current,
        (handle) => revision === pressedRevision && activeHandleRef.current === handle,
        transport(press)
      )
      let holdStarted = false
      return {
        tap: () => (holdStarted ? Promise.resolve(false) : sender(input)),
        hold: (firstRepeatDelayMs?: number) => {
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
    activeHandleRef,
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
    isAttaching: false,
    isAttachmentBusy: false,
    terminalModes: new Map(),
    visibleBuiltInAccessoryKeys: [],
    attachImage: vi.fn<DockFields['attachImage']>(async () => {}),
    toggleDisplayMode: vi.fn<DockFields['toggleDisplayMode']>(async () => {}),
    toolbarItemIds: items
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `fields` is annotated with, so type-checked against, every controller member the toolbar, pad, row, sheet and open keys read; they read no other member.
  const controller = fields as MobileSessionController
  return {
    delivered,
    /** Each parked send's post-await recheck, in order. */
    rechecked,
    fields,
    /** The controller's global cancel: every call bumps the revision. */
    cancels: cancelAccessoryRepeat,
    controller,
    /** Whether the hold that started last is still repeating. */
    repeating: () => liveStart !== null,
    preparedCount: () => prepared,
    /** Calls to the session repeat's real `start`, however their sends fare. */
    repeatStarts: () => starts,
    /** Sends parked at the live input's await, not yet resolved. */
    parked: () => deferred.length,
    /** Holds later deliveries of `bytes` at the live input's await until `resolve`. */
    defer: (bytes: string) => {
      deferredBytes = bytes
    },
    resolve: async () => {
      deferredBytes = null
      await act(async () => {
        for (const open of deferred.splice(0)) {
          open()
        }
        await Promise.resolve()
      })
    },
    /** The selection hook's scope cancel: the active terminal changed. */
    changeScope: () => {
      activeHandleRef.current = 'term-2'
      revision += 1
      repeat.cancel()
    }
  }
}

export type Session = ReturnType<typeof session>

/** Logs the phase it mounts in: a layout probe in the removal commit runs `read` there. */
export function LayoutProbe({ read }: { read: () => void }) {
  useLayoutEffect(() => {
    read()
  }, [read])
  return null
}
export function PhaseMarker() {
  useEffect(() => {
    phases.push('passive')
  }, [])
  return null
}

/** Keeps the sheet's children mounted while open or closing, as keyed-bottom-drawer does. */
export function DrawerStub({ shown, children }: { shown: boolean; children: ReactNode }) {
  return shown ? createElement(Fragment, null, children) : null
}

type DockProps = {
  variant: TerminalAccessoryKeysVariant
  dockHeight?: number | null
  /** Rendered after the dock in the same commit (a probe or marker). */
  extra?: ReactNode
  /** Unmounts the dock while keeping the root. */
  gone?: boolean
  /** The sheet variant inside the drawer stub; false once its hide finished. */
  drawerShown?: boolean
}

export const roots: { unmount: () => void; container: HTMLElement }[] = []

/** Mounts one dock instance; `rerender` keeps that same instance (Flip). */
export function mountDock(s: Session, initial: DockProps, { strict = false } = {}) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push({ unmount: () => root.unmount(), container })
  const element = ({ variant, dockHeight = null, extra = null, gone, drawerShown }: DockProps) => {
    const dock = gone
      ? null
      : createElement(MobileSessionAccessoryKeys, {
          controller: s.controller,
          variant,
          onMoreKeys: () => {},
          dockHeight,
          onCollapseDock: () => {}
        })
    const placed =
      drawerShown === undefined ? dock : <DrawerStub shown={drawerShown}>{dock}</DrawerStub>
    const tree = createElement(Fragment, null, placed, extra)
    return strict ? createElement(StrictMode, null, tree) : tree
  }
  let current = initial
  act(() => root.render(element(initial)))
  const instance = () => dockFiber(container)
  const mountedAs = instance()
  return {
    container,
    rerender: (next: Partial<DockProps>) => {
      current = { ...current, extra: null, ...next }
      act(() => root.render(element(current)))
    },
    /** Same `MobileSessionAccessoryKeys` instance as at mount (Flip's mount counter). */
    sameInstance: () => {
      const now = instance()
      return now !== null && (now === mountedAs || now === mountedAs?.alternate)
    }
  }
}

type Fiber = { type?: unknown; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null }
type HostRoot = { stateNode?: { current?: Fiber } }
/**
 * The dock's fiber in the committed tree. The container keeps the HostRoot fiber that createRoot
 * made, which goes stale after the first commit; its FiberRoot's `current` is the live one. A
 * remount makes a new fiber, which is neither the mounted one nor its alternate.
 */
function dockFiber(container: HTMLElement): Fiber | null {
  const rootKey = Object.keys(container).find((name) => name.startsWith('__reactContainer$'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: React stores the HostRoot fiber on its container under this key; only stateNode.current is read from it.
  const created = rootKey ? (container as unknown as Record<string, HostRoot>)[rootKey] : null
  const live = created?.stateNode?.current ?? null
  const stack = live ? [live] : []
  while (stack.length > 0) {
    const fiber = stack.pop()!
    if (fiber.type === MobileSessionAccessoryKeys) {
      return fiber
    }
    if (fiber.sibling) {
      stack.push(fiber.sibling)
    }
    if (fiber.child) {
      stack.push(fiber.child)
    }
  }
  return null
}

const PAD = '[role="group"][aria-label="D-pad"]'
const inPad = (node: Element) => node.closest(PAD) !== null

/** A key of the dock outside the D-pad: the toolbar's, the row's or the sheet's. */
export function key(label: string, scope: ParentNode): HTMLElement {
  const found = [...scope.querySelectorAll<HTMLElement>(`[aria-label="${label}"]`)].find(
    (node) => !inPad(node) && node.getAttribute('role') !== 'group'
  )
  if (!found) {
    throw new Error(`no key labelled ${label}`)
  }
  return found
}
export function padKey(label: string, scope: ParentNode): HTMLElement {
  const found = scope.querySelector(PAD)?.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  if (!found) {
    throw new Error(`no D-pad key labelled ${label}`)
  }
  return found
}
export const padShown = (scope: ParentNode) => scope.querySelector(PAD) !== null

// The props a host node's nearest component above it was rendered with: react-native-web
// measures layout, and runs a Pressable's long press, from there, out of a test DOM's reach.
export function componentProp<T>(node: Element, name: string): T {
  const fiberKey = Object.keys(node).find((field) => field.startsWith('__reactFiber$'))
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

/** An assistive click on the toolbar's D-pad button, after laying it out for the pad's anchor. */
export function openPad(scope: HTMLElement) {
  const dpad = key('D-pad', scope)
  act(() => {
    componentProp<(event: unknown) => void>(
      dpad,
      'onLayout'
    )({
      nativeEvent: { layout: { x: 0, y: 0, width: 44, height: 44 } }
    })
  })
  click(dpad, 0)
  if (!padShown(scope)) {
    throw new Error('the D-pad did not open')
  }
}
/** Closes the pad through the D-pad button's captured onPress: a non-discrete commit. */
export function closePad(scope: HTMLElement) {
  const onPress = componentProp<(event: unknown) => void>(key('D-pad', scope), 'onPress')
  act(() => onPress({ type: 'click', nativeEvent: { detail: 0 } }))
}

export const click = (target: HTMLElement, detail: 0 | 1) =>
  act(() => {
    target.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
  })
export function keyEvent(
  target: EventTarget,
  type: 'keydown' | 'keyup',
  keyName: ' ' | 'Enter',
  repeat = false
) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent(type, { key: keyName, repeat, bubbles: true, cancelable: true })
    )
  })
}
export function keyDown(target: HTMLElement, keyName: ' ' | 'Enter') {
  act(() => target.focus())
  keyEvent(target, 'keydown', keyName)
}
export const mouseDown = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  })
export const mouseUp = (target: HTMLElement) =>
  act(() => {
    target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
  })

export async function holdFor(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 5) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5)
    })
  }
}
/** Deliveries by `press` (any when omitted) over the next `ms`. */
export async function sendsOver(s: Session, ms: number, press?: number) {
  const before = s.delivered.length
  await holdFor(ms)
  const sent = s.delivered.slice(before)
  return sent.filter((entry) => press === undefined || entry.press === press).length
}
/** Deliveries from presses prepared after the first `after` (fresh sends, H-ID). */
export const freshSends = (s: Session, after: number) =>
  s.delivered.filter((entry) => entry.press > after).length

// Undoes each resize in reverse at teardown, pass or fail, so the next test starts at the
// original size and its own resize is a change react-native-web reports.
const restoreSizes: (() => void)[] = []

/**
 * Resizes the window as a turn would. The open keys end their presses on a new size; a gate that
 * relies on it is void unless that end (which cancels globally, R-OK) was observed.
 */
export function resizeWindow(s: Session) {
  const cancels = s.cancels.mock.calls.length
  const sizes: [object, string, number][] = [
    [window, 'innerWidth', 812],
    [window, 'innerHeight', 375],
    [document.documentElement, 'clientWidth', 812],
    [document.documentElement, 'clientHeight', 375]
  ]
  act(() => {
    for (const [target, name, value] of sizes) {
      const own = Object.getOwnPropertyDescriptor(target, name)
      restoreSizes.push(() =>
        own ? Object.defineProperty(target, name, own) : Reflect.deleteProperty(target, name)
      )
      Object.defineProperty(target, name, { configurable: true, value })
    }
    window.dispatchEvent(new Event('resize'))
  })
  if (s.cancels.mock.calls.length === cancels) {
    throw new Error('void: the open keys did not see the resize')
  }
}
/** PC-focus: a gate that mixes a keyboard hold and a pointer is void once focus moved. */
export function assertFocusKept(held: HTMLElement) {
  if (document.activeElement !== held) {
    throw new Error('void: focus left the keyboard-held control (PC-focus)')
  }
}

export function unmountAll() {
  for (const { unmount, container } of roots.splice(0)) {
    act(() => unmount())
    container.remove()
  }
  phases.length = 0
  if (restoreSizes.length > 0) {
    // Last in, first out: each descriptor goes back over the override recorded after it.
    for (let restore = restoreSizes.pop(); restore; restore = restoreSizes.pop()) {
      restore()
    }
    window.dispatchEvent(new Event('resize'))
  }
}
