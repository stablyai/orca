import { createElement, type ReactElement } from 'react'
import { Pressable } from 'react-native'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DUO_RAIL_BACK_SIZE,
  DUO_STATUS_COLUMN_SLACK_FOLDED,
  DUO_STATUS_COLUMN_SLACK_UNFOLDED,
  DUO_STATUS_FOCUS_ROW_MARGIN,
  DUO_STATUS_GLYPH_FROM_EDGE,
  DUO_STATUS_GLYPH_SIZE
} from '../layout/duo-status-row'
import { getSideRailStrip } from '../layout/side-rail-strip'
import { spacing } from '../theme/mobile-theme'
import { DuoRailBackButton } from './DuoRailBackButton'
import {
  backSwitcherHoldDelayToMs,
  normalizeBackSwitcherHoldDelay,
  setBackSwitcherHoldDelay
} from './back-switcher/back-switcher-hold-delay-preference'
import { duoRailBackVisible, performSessionRailBack } from './duo-rail-back'
import { useSessionRailBack } from './use-duo-rail-back.web'

type CapturedPanGesture = {
  enabledValue: boolean
  longPressMs: number | null
  minDistanceValue: number | null
  onBegin?: (event: { absoluteX: number; absoluteY: number }) => void
  onStart?: (event: { absoluteX: number; absoluteY: number }) => void
  onUpdate?: (event: { absoluteX: number; absoluteY: number }) => void
  onFinalize?: (event: unknown, success: boolean) => void
}

type CapturedTapGesture = {
  enabledValue: boolean
  maxDurationMs: number | null
  onEnd?: (event: unknown, success: boolean) => void
}

type SwitcherEntry = {
  kind: 'item'
  item:
    | {
        id: string
        kind: 'thread'
        hostId: string
        worktreeId: string
        title: string
      }
    | {
        id: string
        kind: 'bot'
        bot: { id: string; name: string; folderWorkspaceId: string }
        place: { pairedHostId: string; executionHost: string }
        title: string
      }
  top: number
  height: number
}

const scene = vi.hoisted<{
  width: number
  height: number
  insets: { top: number; right: number; bottom: number; left: number }
  occlusions: Array<{ x: number; y: number; width: number; height: number }>
  expanded: boolean
  keyboardInset: number
  pressBack: (() => boolean) | null
  lastPanGesture: CapturedPanGesture | null
  lastTapGesture: CapturedTapGesture | null
  triggerEdgeBump: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
  triggerSelection: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
  openBotHome: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
  openMobileSession: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
  switcherEntries: SwitcherEntry[]
}>(() => ({
  width: 951,
  height: 669,
  insets: { top: 0, right: 84, bottom: 34, left: 0 },
  occlusions: [{ x: 867, y: 0, width: 84, height: 124 }],
  expanded: false,
  keyboardInset: 0,
  pressBack: null,
  lastPanGesture: null,
  lastTapGesture: null,
  triggerEdgeBump: vi.fn<(...args: unknown[]) => void>(),
  triggerSelection: vi.fn<(...args: unknown[]) => void>(),
  openBotHome: vi.fn<(...args: unknown[]) => void>(),
  openMobileSession: vi.fn<(...args: unknown[]) => void>(),
  switcherEntries: []
}))

const storageMap = vi.hoisted(() => new Map<string, string>())
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storageMap.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storageMap.set(key, value)
    }),
    removeItem: vi.fn(async (key: string) => {
      storageMap.delete(key)
    })
  }
}))

vi.mock('react-native', () => ({
  View: 'View',
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles },
  useWindowDimensions: () => ({ width: scene.width, height: scene.height })
}))
vi.mock('lucide-react-native', () => ({ ChevronLeft: 'ChevronLeft' }))
vi.mock('../layout/side-safe-area', () => ({
  useWindowSafeAreaInsets: () => scene.insets
}))
vi.mock('../layout/reserved-regions', () => ({
  useReservedRegions: () => ({ divisions: [], occlusions: scene.occlusions })
}))
vi.mock('./duo-chat-width', () => ({
  useDuoChatExpanded: () => scene.expanded
}))
vi.mock('../transport/connection/client-context.web', () => ({
  usePageBridgeClientIfPresent: () =>
    scene.pressBack === null ? null : { pressBack: scene.pressBack }
}))
vi.mock('react-native-gesture-handler', () => {
  const panChain = () => {
    const captured: CapturedPanGesture = {
      enabledValue: true,
      longPressMs: null,
      minDistanceValue: null
    }
    scene.lastPanGesture = captured
    const api = {
      enabled: (value: boolean) => {
        captured.enabledValue = value
        return api
      },
      activateAfterLongPress: (ms: number) => {
        captured.longPressMs = ms
        return api
      },
      minDistance: (distance: number) => {
        captured.minDistanceValue = distance
        return api
      },
      shouldCancelWhenOutside: () => api,
      runOnJS: () => api,
      onBegin: (fn: (event: { absoluteX: number; absoluteY: number }) => void) => {
        captured.onBegin = fn
        return api
      },
      onStart: (fn: (event: { absoluteX: number; absoluteY: number }) => void) => {
        captured.onStart = fn
        return api
      },
      onUpdate: (fn: (event: { absoluteX: number; absoluteY: number }) => void) => {
        captured.onUpdate = fn
        return api
      },
      onFinalize: (fn: (event: unknown, success: boolean) => void) => {
        captured.onFinalize = fn
        return api
      }
    }
    return api
  }
  const tapChain = () => {
    const captured: CapturedTapGesture = {
      enabledValue: true,
      maxDurationMs: null
    }
    scene.lastTapGesture = captured
    const api = {
      enabled: (value: boolean) => {
        captured.enabledValue = value
        return api
      },
      maxDuration: (ms: number) => {
        captured.maxDurationMs = ms
        return api
      },
      shouldCancelWhenOutside: () => api,
      runOnJS: () => api,
      onEnd: (fn: (event: unknown, success: boolean) => void) => {
        captured.onEnd = fn
        return api
      }
    }
    return api
  }
  return {
    Gesture: {
      Pan: panChain,
      Tap: tapChain,
      Exclusive: (...gestures: unknown[]) => ({ gestures })
    },
    GestureDetector: ({ children }: { children: unknown }) => children
  }
})
vi.mock('../platform/haptics/haptics', () => ({
  triggerEdgeBump: (...args: unknown[]) => scene.triggerEdgeBump(...args),
  triggerSelection: (...args: unknown[]) => scene.triggerSelection(...args)
}))
vi.mock('./back-switcher/DuoRailBackQuickSwitcherCard', () => ({
  BackSwitcherPopoverCard: 'BackSwitcherPopoverCard'
}))
vi.mock('../bots/MobileBotAvatar', () => ({ MobileBotAvatar: 'MobileBotAvatar' }))
vi.mock('../bots/use-open-bot-home', () => ({
  useOpenBotHome: () => scene.openBotHome
}))
vi.mock('./use-open-mobile-session', () => ({
  useOpenMobileSession: () => scene.openMobileSession
}))
vi.mock('./back-switcher/use-back-switcher-data', () => ({
  useBackSwitcherData: () => ({
    hostId: 'h1',
    currentWorktreeId: undefined,
    currentExecutionHost: undefined,
    sections: [],
    layout: {
      entries: scene.switcherEntries,
      contentHeight: Math.max(84, scene.switcherEntries.length * 42 + 12)
    },
    loading: false
  })
}))

const RIGHT_RAIL = {
  windowWidth: 951,
  windowHeight: 669,
  insets: { top: 0, right: 84, bottom: 34, left: 0 },
  occlusions: [{ x: 867, y: 0, width: 84, height: 124 }]
}

function resetScene(): void {
  storageMap.clear()
  scene.width = RIGHT_RAIL.windowWidth
  scene.height = RIGHT_RAIL.windowHeight
  scene.insets = { ...RIGHT_RAIL.insets }
  scene.occlusions = RIGHT_RAIL.occlusions.map((region) => ({ ...region }))
  scene.expanded = false
  scene.keyboardInset = 0
  scene.pressBack = null
  scene.lastPanGesture = null
  scene.lastTapGesture = null
  scene.triggerEdgeBump.mockReset()
  scene.triggerSelection.mockReset()
  scene.openBotHome.mockReset()
  scene.openMobileSession.mockReset()
  scene.switcherEntries = []
  setBackSwitcherHoldDelay('500')
}

function railButton(chatVisible: boolean, onBack: () => void): ReactElement {
  return createElement(DuoRailBackButton, {
    chatVisible,
    keyboardInset: scene.keyboardInset,
    onBack
  })
}

function mount(element: ReactElement): ReactTestRenderer {
  let renderer: ReactTestRenderer | undefined
  act(() => {
    renderer = create(element)
  })
  if (renderer === undefined) {
    throw new Error('renderer did not mount')
  }
  return renderer
}

function hostNamed(type: unknown, name: string): boolean {
  return typeof type === 'string' && type === name
}

function flatStyle(style: unknown): Record<string, unknown> {
  const entries = [style].flat().filter((entry) => entry != null && typeof entry === 'object')
  return Object.assign({}, ...entries)
}

function restingStyle(style: unknown): Record<string, unknown> {
  const resolved = typeof style === 'function' ? style({ pressed: false }) : style
  return flatStyle(resolved)
}

// Press opacity lives on the pressable. The circle is its child view.
function drawnCircle(button: { props: { children?: unknown } }): {
  props: { style?: unknown; children?: unknown }
} {
  const child = button.props.children
  if (child == null || typeof child !== 'object' || !('props' in child)) {
    throw new Error('rail back circle is the pressable child')
  }
  const props = child.props
  if (!props || typeof props !== 'object') {
    throw new Error('rail back circle has props')
  }
  return { props }
}

function chevronsIn(circle: { props: { children?: unknown } }): { props: { size?: number } }[] {
  return [circle.props.children]
    .flat()
    .filter((child): child is { type: unknown; props: { size?: number } } => {
      return (
        child != null &&
        typeof child === 'object' &&
        'type' in child &&
        hostNamed(child.type, 'ChevronLeft')
      )
    })
}

function backs(root: ReactTestRenderer) {
  return root.root.findAll(
    (node) =>
      hostNamed(node.type, 'Pressable') && node.props.accessibilityLabel === 'Back to worktrees'
  )
}

function railSlot(root: ReactTestRenderer) {
  let cursor = backs(root)[0]?.parent ?? null
  while (cursor !== null) {
    if (hostNamed(cursor.type, 'View') && cursor.props.style?.position === 'absolute') {
      return cursor
    }
    cursor = cursor.parent
  }
  return undefined
}

function PageProbe({ nativeBack }: { nativeBack: () => void }) {
  const onBack = useSessionRailBack(nativeBack)
  return createElement(Pressable, { accessibilityLabel: 'probe', onPress: onBack })
}

describe('the Duo rail back button', () => {
  beforeEach(resetScene)

  it('shows only while chat is collapsed beside a status column', () => {
    const strip = getSideRailStrip(RIGHT_RAIL)
    const shown = { chatVisible: true, expanded: false, strip, keyboardInset: 0 }
    expect(duoRailBackVisible(shown)).toBe(true)
    expect(duoRailBackVisible({ ...shown, expanded: true })).toBe(false)
    expect(duoRailBackVisible({ ...shown, chatVisible: false })).toBe(false)
    expect(duoRailBackVisible({ ...shown, strip: null })).toBe(false)
    expect(duoRailBackVisible({ ...shown, keyboardInset: 312 })).toBe(false)

    const onBack = vi.fn()
    const collapsed = mount(railButton(true, onBack))
    const button = backs(collapsed)
    expect(button).toHaveLength(1)
    const column = RIGHT_RAIL.occlusions[0]!
    const unfoldedLift = DUO_STATUS_COLUMN_SLACK_UNFOLDED - DUO_STATUS_FOCUS_ROW_MARGIN - spacing.xs
    expect(railSlot(collapsed)?.props.style).toMatchObject({
      top: column.y + column.height - unfoldedLift,
      left:
        RIGHT_RAIL.windowWidth -
        (DUO_STATUS_GLYPH_FROM_EDGE + DUO_STATUS_GLYPH_SIZE / 2) -
        DUO_RAIL_BACK_SIZE / 2,
      width: DUO_RAIL_BACK_SIZE,
      height: DUO_RAIL_BACK_SIZE
    })
    expect(restingStyle(button[0]?.props.style)).toMatchObject({ padding: 4, margin: -4 })
    const circle = drawnCircle(button[0]!)
    expect(flatStyle(circle.props.style)).toMatchObject({
      width: DUO_RAIL_BACK_SIZE,
      height: DUO_RAIL_BACK_SIZE
    })
    expect(chevronsIn(circle)[0]?.props.size).toBe(28)
    act(() => {
      button[0]?.props.onPress()
    })
    expect(onBack).toHaveBeenCalledTimes(1)

    scene.expanded = true
    expect(backs(mount(railButton(true, onBack)))).toHaveLength(0)

    scene.expanded = false
    scene.insets = { top: 0, right: 0, bottom: 34, left: 0 }
    scene.occlusions = []
    expect(backs(mount(railButton(true, onBack)))).toHaveLength(0)

    resetScene()
    expect(backs(mount(railButton(false, onBack)))).toHaveLength(0)
  })

  it('follows the rail to the left and keeps the header chevron', () => {
    scene.insets = { top: 0, right: 0, bottom: 34, left: 84 }
    const occlusion = { x: 0, y: 545, width: 84, height: 124 }
    scene.occlusions = [occlusion]
    const left = mount(railButton(true, vi.fn()))
    const unfoldedLift = DUO_STATUS_COLUMN_SLACK_UNFOLDED - DUO_STATUS_FOCUS_ROW_MARGIN - spacing.xs
    expect(railSlot(left)?.props.style).toMatchObject({
      left: DUO_STATUS_GLYPH_FROM_EDGE + DUO_STATUS_GLYPH_SIZE / 2 - DUO_RAIL_BACK_SIZE / 2,
      width: DUO_RAIL_BACK_SIZE,
      top: occlusion.y + unfoldedLift - DUO_RAIL_BACK_SIZE
    })
    expect(chevronsIn(drawnCircle(backs(left)[0]!))).toHaveLength(1)
  })

  it('sits below the cover status occlusion instead of under the camera', () => {
    const glyph = { x: 399.67, y: 29.33, width: 37, height: 37 }
    const column = { x: 382, y: 0, width: 84, height: 174 }
    scene.width = 466
    scene.height = 678
    scene.insets = { top: 0, right: 84, bottom: 34, left: 0 }
    scene.occlusions = [glyph, column]
    const cover = mount(railButton(true, vi.fn()))
    const slot = railSlot(cover)?.props.style
    const foldedLift = DUO_STATUS_COLUMN_SLACK_FOLDED - DUO_STATUS_FOCUS_ROW_MARGIN - spacing.xs
    expect(slot).toMatchObject({
      top: column.y + column.height - foldedLift,
      left: glyph.x + glyph.width / 2 - DUO_RAIL_BACK_SIZE / 2,
      width: DUO_RAIL_BACK_SIZE,
      height: DUO_RAIL_BACK_SIZE
    })
    expect(slot.left + slot.width / 2).toBe(glyph.x + glyph.width / 2)
    const misses = (region: { x: number; y: number; width: number; height: number }) =>
      slot.left + slot.width <= region.x ||
      slot.left >= region.x + region.width ||
      slot.top + slot.height <= region.y ||
      slot.top >= region.y + region.height
    expect(slot.left).toBeGreaterThanOrEqual(column.x)
    expect(slot.left + slot.width).toBeLessThanOrEqual(column.x + column.width)
    expect(misses(glyph)).toBe(true)
  })

  it('hides while the keyboard is up and returns when it closes', () => {
    scene.keyboardInset = 320
    expect(backs(mount(railButton(true, vi.fn())))).toHaveLength(0)
    scene.keyboardInset = 0
    expect(backs(mount(railButton(true, vi.fn())))).toHaveLength(1)
  })

  it('presses through the page Back claim, and the session back when the page cannot', () => {
    const nativeBack = vi.fn()
    const pageBack = vi.fn(() => true)
    performSessionRailBack(pageBack, nativeBack)
    expect(pageBack).toHaveBeenCalledTimes(1)
    expect(nativeBack).not.toHaveBeenCalled()
    performSessionRailBack(() => false, nativeBack)
    performSessionRailBack(null, nativeBack)
    expect(nativeBack).toHaveBeenCalledTimes(2)

    const took = vi.fn()
    scene.pressBack = vi.fn(() => true)
    const claimed = mount(createElement(PageProbe, { nativeBack: took }))
    act(() => {
      claimed.root.findByProps({ accessibilityLabel: 'probe' }).props.onPress()
    })
    expect(scene.pressBack).toHaveBeenCalledTimes(1)
    expect(took).not.toHaveBeenCalled()

    scene.pressBack = vi.fn(() => false)
    const missed = mount(createElement(PageProbe, { nativeBack: took }))
    act(() => {
      missed.root.findByProps({ accessibilityLabel: 'probe' }).props.onPress()
    })
    expect(took).toHaveBeenCalledTimes(1)

    scene.pressBack = null
    const native = mount(createElement(PageProbe, { nativeBack: took }))
    act(() => {
      native.root.findByProps({ accessibilityLabel: 'probe' }).props.onPress()
    })
    expect(took).toHaveBeenCalledTimes(2)
  })

  it('defaults the quick-switcher hold delay to 500 ms and honors configured presets live', () => {
    expect(normalizeBackSwitcherHoldDelay(undefined)).toBe('500')
    expect(normalizeBackSwitcherHoldDelay(null)).toBe('500')
    expect(normalizeBackSwitcherHoldDelay('invalid')).toBe('500')
    expect(normalizeBackSwitcherHoldDelay('0')).toBe('off')
    expect(normalizeBackSwitcherHoldDelay('off')).toBe('off')
    expect(normalizeBackSwitcherHoldDelay('250')).toBe('250')
    expect(normalizeBackSwitcherHoldDelay('750')).toBe('750')
    expect(normalizeBackSwitcherHoldDelay('1000')).toBe('1000')
    expect(backSwitcherHoldDelayToMs('off')).toBe(0)
    expect(backSwitcherHoldDelayToMs('500')).toBe(500)
    expect(backSwitcherHoldDelayToMs('750')).toBe(750)

    const onBack = vi.fn()
    const mounted = mount(railButton(true, onBack))
    const hasPopover = () =>
      mounted.root.findAll((node) => node.props.accessibilityRole === 'menu').length > 0

    // Default threshold is 500 ms, enabled, and minDistance cannot trigger before activateAfterLongPress.
    expect(scene.lastPanGesture?.enabledValue).toBe(true)
    expect(scene.lastPanGesture?.longPressMs).toBe(500)
    expect(scene.lastPanGesture?.minDistanceValue).toBeGreaterThan(1000)
    expect(scene.lastTapGesture?.maxDurationMs).toBe(499)
    expect(hasPopover()).toBe(false)

    // Holding shorter than 500 ms (e.g. 450 ms) never activates the gesture; releasing triggers normal back once.
    const simulateHold = (heldMs: number) => {
      const gesture = scene.lastPanGesture
      const threshold = gesture?.longPressMs ?? 0
      const activated = Boolean(gesture?.enabledValue) && threshold > 0 && heldMs >= threshold
      act(() => {
        if (activated) {
          gesture?.onStart?.({ absoluteX: 900, absoluteY: 160 })
        } else {
          gesture?.onFinalize?.({}, false)
          if (
            scene.lastTapGesture?.enabledValue &&
            heldMs <= (scene.lastTapGesture.maxDurationMs ?? 0)
          ) {
            scene.lastTapGesture.onEnd?.({}, true)
          }
          backs(mounted)[0]?.props.onPress()
        }
      })
      return activated
    }

    expect(simulateHold(450)).toBe(false)
    expect(hasPopover()).toBe(false)
    expect(scene.triggerEdgeBump).not.toHaveBeenCalled()
    expect(onBack).toHaveBeenCalledTimes(1)

    // Holding >= 500 ms opens the popover, triggers haptics, and suppresses normal back on release.
    expect(simulateHold(500)).toBe(true)
    expect(hasPopover()).toBe(true)
    expect(scene.triggerEdgeBump).toHaveBeenCalledTimes(1)
    act(() => {
      scene.lastPanGesture?.onFinalize?.({}, true)
      backs(mounted)[0]?.props.onPress()
    })
    expect(hasPopover()).toBe(false)
    expect(onBack).toHaveBeenCalledTimes(1)

    // Changing to 750 ms takes effect immediately without remounting.
    act(() => {
      setBackSwitcherHoldDelay('750')
    })
    expect(scene.lastPanGesture?.enabledValue).toBe(true)
    expect(scene.lastPanGesture?.longPressMs).toBe(750)

    // Changing to 250 ms takes effect immediately.
    act(() => {
      setBackSwitcherHoldDelay('250')
    })
    expect(scene.lastPanGesture?.enabledValue).toBe(true)
    expect(scene.lastPanGesture?.longPressMs).toBe(250)
    expect(simulateHold(250)).toBe(true)
    expect(hasPopover()).toBe(true)

    // Changing to Off disables the gesture immediately and closes any open popover.
    act(() => {
      setBackSwitcherHoldDelay('off')
    })
    expect(scene.lastPanGesture?.enabledValue).toBe(false)
    expect(hasPopover()).toBe(false)

    // While Off, even a long hold never opens the popover and pressing triggers normal back.
    const bumpCountBefore = scene.triggerEdgeBump.mock.calls.length
    expect(simulateHold(1500)).toBe(false)
    expect(hasPopover()).toBe(false)
    expect(scene.triggerEdgeBump).toHaveBeenCalledTimes(bumpCountBefore)
  })

  it('never opens on touch-down or micro-movement before holdDelayMs and switches on hold + drag + release', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-17T10:00:00.000Z'))
      scene.switcherEntries = [
        {
          kind: 'item',
          item: {
            id: 'thread:wt-a',
            kind: 'thread',
            hostId: 'h1',
            worktreeId: 'wt-a',
            title: 'Alpha'
          },
          top: 6,
          height: 42
        },
        {
          kind: 'item',
          item: {
            id: 'thread:wt-b',
            kind: 'thread',
            hostId: 'h1',
            worktreeId: 'wt-b',
            title: 'Beta'
          },
          top: 48,
          height: 42
        }
      ]

      const onBack = vi.fn()
      const mounted = mount(railButton(true, onBack))
      const hasPopover = () =>
        mounted.root.findAll((node) => node.props.accessibilityRole === 'menu').length > 0

      // 1. onBegin alone NEVER opens the popover.
      act(() => {
        scene.lastPanGesture?.onBegin?.({ absoluteX: 900, absoluteY: 160 })
      })
      expect(hasPopover()).toBe(false)
      expect(scene.triggerEdgeBump).not.toHaveBeenCalled()

      // 2. Even if Pan fires onStart immediately (0ms) with slight thumb wobble (5px), popover waits for holdDelayMs.
      act(() => {
        scene.lastPanGesture?.onStart?.({ absoluteX: 900, absoluteY: 160 })
        vi.advanceTimersByTime(200)
        scene.lastPanGesture?.onUpdate?.({ absoluteX: 904, absoluteY: 163 })
      })
      expect(hasPopover()).toBe(false)
      expect(scene.triggerEdgeBump).not.toHaveBeenCalled()

      // 3. Lifting before holdDelayMs cancels pending open and navigates back once with zero popover flash.
      act(() => {
        vi.advanceTimersByTime(150)
        scene.lastPanGesture?.onFinalize?.({}, false)
        scene.lastTapGesture?.onEnd?.({}, true)
      })
      expect(hasPopover()).toBe(false)
      expect(scene.triggerEdgeBump).not.toHaveBeenCalled()
      expect(onBack).toHaveBeenCalledTimes(1)

      // 4. Holding >= 1000ms after switching to 1.0s opens popover only after 1000ms, then drag-highlights and switches.
      act(() => {
        setBackSwitcherHoldDelay('1000')
      })
      expect(scene.lastPanGesture?.longPressMs).toBe(1000)

      act(() => {
        scene.lastPanGesture?.onBegin?.({ absoluteX: 900, absoluteY: 160 })
        scene.lastPanGesture?.onStart?.({ absoluteX: 900, absoluteY: 160 })
        vi.advanceTimersByTime(950)
      })
      expect(hasPopover()).toBe(false)

      act(() => {
        vi.advanceTimersByTime(60)
      })
      expect(hasPopover()).toBe(true)
      expect(scene.triggerEdgeBump).toHaveBeenCalledTimes(1)

      // Drag onto the second row ('Beta') inside the popover (left ~600..864, top ~116+48..116+90) and release.
      act(() => {
        scene.lastPanGesture?.onUpdate?.({ absoluteX: 720, absoluteY: 185 })
      })
      expect(scene.triggerSelection).toHaveBeenCalledTimes(1)

      act(() => {
        scene.lastPanGesture?.onFinalize?.({}, true)
      })
      expect(hasPopover()).toBe(false)
      expect(scene.openMobileSession).toHaveBeenCalledWith({
        hostId: 'h1',
        worktreeId: 'wt-b',
        name: 'Beta'
      })
      expect(onBack).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('invokes openBotHome with the owning host place when releasing on a cross-host or relayed bot', () => {
    const macBot = { id: 'mac-claude', name: 'Local Coding Claude', folderWorkspaceId: 'fw_claude' }
    const relayedBot = {
      id: 'ha-coord',
      name: 'Orca Coordinator',
      folderWorkspaceId: 'fw_coord'
    }
    scene.switcherEntries = [
      {
        kind: 'item',
        item: {
          id: 'bot:host-mac:local:mac-claude',
          kind: 'bot',
          bot: macBot,
          place: { pairedHostId: 'host-mac', executionHost: 'local' },
          title: macBot.name
        },
        top: 6,
        height: 42
      },
      {
        kind: 'item',
        item: {
          id: 'bot:host-mac:runtime:orca-ha:ha-coord',
          kind: 'bot',
          bot: relayedBot,
          place: { pairedHostId: 'host-mac', executionHost: 'runtime:orca-ha' },
          title: relayedBot.name
        },
        top: 48,
        height: 42
      }
    ]

    const onBack = vi.fn()
    mount(railButton(true, onBack))

    // Hold >= 500ms, drag to the first row (Local Coding Claude on host-mac), and release.
    act(() => {
      scene.lastPanGesture?.onStart?.({ absoluteX: 900, absoluteY: 160 })
    })
    act(() => {
      scene.lastPanGesture?.onUpdate?.({ absoluteX: 720, absoluteY: 140 })
    })
    act(() => {
      scene.lastPanGesture?.onFinalize?.({}, true)
    })
    expect(scene.openBotHome).toHaveBeenCalledWith(
      { pairedHostId: 'host-mac', executionHost: 'local' },
      macBot
    )

    // Hold >= 500ms, drag to the second row (relayed Orca Coordinator on runtime:orca-ha), and release.
    act(() => {
      scene.lastPanGesture?.onStart?.({ absoluteX: 900, absoluteY: 160 })
    })
    act(() => {
      scene.lastPanGesture?.onUpdate?.({ absoluteX: 720, absoluteY: 185 })
    })
    act(() => {
      scene.lastPanGesture?.onFinalize?.({}, true)
    })
    expect(scene.openBotHome).toHaveBeenCalledWith(
      { pairedHostId: 'host-mac', executionHost: 'runtime:orca-ha' },
      relayedBot
    )
    expect(onBack).not.toHaveBeenCalled()
  })
})
