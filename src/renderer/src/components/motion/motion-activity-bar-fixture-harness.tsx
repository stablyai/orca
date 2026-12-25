import { useState } from 'react'
import {
  Activity,
  Files,
  GitBranch,
  ListChecks,
  Lock,
  Plug,
  Sparkles,
  SquareStack
} from 'lucide-react'
import type { PluginMotionPresetRegistration } from '../../../../shared/plugins/artifacts/plugin-motion-preset-artifact'
import type { MotionTargetId } from '../../../../shared/motion/motion-presets'
import type { MotionPresetSelection } from '../../../../shared/motion/motion-settings-types'
import type { ActiveRightSidebarTab } from '../../../../shared/ui-chrome/ui-chrome-types'
import { useAppStore } from '@/store'
import { usePluginMotionPresetStore } from '@/store/plugins/appearance/plugin-motion-presets'
import type { ActivityBarItem } from '../right-sidebar/activity-bar/activity-bar-buttons'
import { getTopActivityBarLayout } from '../right-sidebar/activity-bar/activity-bar-overflow'
import { RightSidebarTopActivityBar } from '../right-sidebar/activity-bar/right-sidebar-top-activity-bar'
import { useMeasuredWidth } from '../right-sidebar/layout/right-sidebar-measured-width'
import { RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING } from '../right-sidebar/layout/right-sidebar-titlebar-drag-regions'

export const MAGNETIC_PRESET_ID = 'plugin:local.magnetic-motion/magnetic-slide'

export const MAGNETIC_REGISTRATION: PluginMotionPresetRegistration = {
  id: MAGNETIC_PRESET_ID,
  pluginKey: 'local.magnetic-motion',
  pluginName: 'Magnetic Motion',
  label: 'Magnetic slide',
  revision: 'fixture',
  targets: ['rightSidebar.activityBar', 'chat.rightSidebarSegments'],
  events: {
    switch: {
      kind: 'slide-magnetic',
      durationMs: 320,
      easing: 'out-cubic',
      stretch: { min: 1.05, max: 1.09, midOffset: 0.62, midScale: 0.96 },
      indicator: {
        fill: 'token:--color-pill-active-bg',
        radius: 'md',
        glow: { color: 'token:--color-pill-active-bg', spreadPx: 12, opacity: 0.35 },
        fade: { fromOpacity: 0.55, toOpacity: 1 }
      },
      icon: { scale: { from: 1, to: 1 }, opacity: { from: 1, to: 1 } }
    },
    press: { kind: 'press-scale', scale: 0.97, durationMs: 90, easing: 'out-cubic' },
    hover: {
      kind: 'glow',
      color: 'token:--color-pill-active-bg',
      opacity: 0.22,
      durationMs: 120,
      easing: 'out-cubic'
    }
  }
}

const unknownKindRegistration: PluginMotionPresetRegistration = {
  ...MAGNETIC_REGISTRATION,
  id: 'plugin:local.magnetic-motion/unknown-kind',
  events: { ...MAGNETIC_REGISTRATION.events }
}
Reflect.set(unknownKindRegistration.events, 'switch', {
  ...MAGNETIC_REGISTRATION.events.switch,
  kind: 'not-a-host-kind'
})

export const UNKNOWN_KIND_REGISTRATION: PluginMotionPresetRegistration = unknownKindRegistration

export const SELECT_MAGNETIC_BOTH: Partial<Record<MotionTargetId, MotionPresetSelection>> = {
  'rightSidebar.activityBar': MAGNETIC_PRESET_ID,
  'chat.rightSidebarSegments': MAGNETIC_PRESET_ID
}

export const BOT_ITEMS: ActivityBarItem[] = [
  {
    id: 'bot-activity',
    icon: Activity,
    title: 'Activity',
    shortcut: '',
    botOnly: true,
    labeledTab: true
  },
  {
    id: 'bot-connectors',
    icon: Plug,
    title: 'Connectors',
    shortcut: '',
    botPageOnly: true,
    labeledTab: true
  },
  { id: 'explorer', icon: Files, title: 'Files', shortcut: '', onBotPage: true, labeledTab: true }
]

export const FLEET_MONITOR_ITEM: ActivityBarItem = {
  id: 'plugin:samples.fleet-monitor:panel',
  pluginKey: 'samples.fleet-monitor',
  icon: Sparkles,
  title: 'Fleet Monitor',
  shortcut: '',
  labeledTab: true
}

export const REPO_ITEMS: ActivityBarItem[] = [
  { id: 'explorer', icon: Files, title: 'Explorer', shortcut: '' },
  { id: 'source-control', icon: GitBranch, title: 'Source Control', shortcut: '' },
  { id: 'workspaces', icon: SquareStack, title: 'Workspaces', shortcut: '' },
  { id: 'vault', icon: Lock, title: 'Vault', shortcut: '' },
  { id: 'plugin:test:panel', pluginKey: 'test', title: 'Plugin', icon: Plug, shortcut: '' },
  { id: 'checks', icon: ListChecks, title: 'Checks', shortcut: '' }
]

export function MotionBar({
  width,
  activeTab: initialTab,
  items,
  isBotPage = false
}: {
  width: number
  activeTab: ActiveRightSidebarTab
  items: ActivityBarItem[]
  isBotPage?: boolean
}): React.JSX.Element {
  const [activeTab, setActiveTab] = useState(initialTab)
  const [stripWidth, setStripWidth] = useState<number | null>(null)
  const stripRef = useMeasuredWidth(setStripWidth)
  const barProps = {
    hasDesktopWindowChrome: false,
    topActivityStripRef: stripRef,
    topActivityLayout: getTopActivityBarLayout(
      items,
      stripWidth,
      activeTab,
      RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING
    ),
    effectiveTab: activeTab,
    onSelectTab: setActiveTab,
    checksStatus: null,
    isBotPage,
    closeButton: <button type="button" aria-label="Toggle right sidebar" />,
    activityBarPosition: 'top' as const,
    onChangeActivityBarPosition: () => {},
    arrangementItems: items
  }
  return (
    <div className="bg-app-canvas text-foreground" style={{ width }}>
      <RightSidebarTopActivityBar {...barProps} />
    </div>
  )
}

async function clickActivityItem(frame: HTMLElement, id: string): Promise<void> {
  frame.querySelector<HTMLButtonElement>(`[data-activity-item-id="${id}"]`)?.click()
}

export function applyMotionFixtureState(
  entries: PluginMotionPresetRegistration[],
  selection: Partial<Record<MotionTargetId, MotionPresetSelection>>
): void {
  usePluginMotionPresetStore.setState({ entries, loaded: true })
  useAppStore.setState((state) =>
    state.settings ? { settings: { ...state.settings, motionPresetByTarget: selection } } : {}
  )
}

type ButtonSnapshot = {
  id: string
  x: number
  y: number
  width: number
  height: number
  text: string
  className: string
  hasIcon: boolean
}

function snapshotButtons(frame: HTMLElement): ButtonSnapshot[] {
  return [...frame.querySelectorAll<HTMLButtonElement>('[data-activity-item-id]')].map((button) => {
    const rect = button.getBoundingClientRect()
    return {
      id: button.dataset.activityItemId ?? '',
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      text: button.textContent ?? '',
      className: button.className,
      hasIcon: button.querySelector('svg') !== null
    }
  })
}

function indicatorSnapshot(frame: HTMLElement): Record<string, unknown> | null {
  const element = frame.querySelector<HTMLElement>('[data-motion-indicator]')
  if (!element) {
    return null
  }
  const rect = element.getBoundingClientRect()
  const style = window.getComputedStyle(element)
  return {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    display: style.display,
    backgroundColor: style.backgroundColor,
    borderRadius: style.borderRadius,
    boxShadow: style.boxShadow,
    transform: style.transform
  }
}

function anchorSnapshot(
  frame: HTMLElement
): { x: number; y: number; width: number; height: number } | null {
  const anchor = frame.querySelector<HTMLElement>('[data-motion-anchor]')
  if (!anchor) {
    return null
  }
  const rect = anchor.getBoundingClientRect()
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

function runningFixtureAnimations(): Animation[] {
  return document.getAnimations().filter((animation) => {
    const effect = animation.effect
    if (!(effect instanceof KeyframeEffect)) {
      return false
    }
    const target = effect.target
    if (!(target instanceof HTMLElement)) {
      return false
    }
    return (
      target.hasAttribute('data-motion-indicator') ||
      target.closest('[data-motion-target]') !== null
    )
  })
}

function readAnimationEvidence(animations: Animation[]): Record<string, unknown>[] {
  return animations.map((animation) => {
    const effect = animation.effect instanceof KeyframeEffect ? animation.effect : null
    const target = effect?.target instanceof HTMLElement ? effect.target : null
    const timing = effect?.getTiming()
    return {
      target: target?.hasAttribute('data-motion-indicator')
        ? 'indicator'
        : (target?.dataset.activityItemId ?? 'other'),
      duration: timing?.duration,
      easing: timing?.easing,
      keyframes: effect?.getKeyframes() ?? []
    }
  })
}

async function waitForFixtureAnimations(): Promise<void> {
  const animations = document.getAnimations()
  await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)))
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}

function recordMotionEvidence(evidence: Record<string, unknown>): void {
  Reflect.set(window, '__motionEvidence', evidence)
}

export async function clickWithMotionEvidence(
  frame: HTMLElement,
  clickedId: string,
  extra?: Record<string, unknown>
): Promise<void> {
  const before = snapshotButtons(frame)
  await clickActivityItem(frame, clickedId)
  const during = {
    animations: readAnimationEvidence(runningFixtureAnimations()),
    indicator: indicatorSnapshot(frame),
    anchor: anchorSnapshot(frame)
  }
  await waitForFixtureAnimations()
  const activeButton = frame.querySelector<HTMLButtonElement>(
    `[data-activity-item-id="${clickedId}"]`
  )
  recordMotionEvidence({
    clickedId,
    during,
    indicator: indicatorSnapshot(frame),
    anchor: anchorSnapshot(frame),
    before,
    after: snapshotButtons(frame),
    activeClassName: activeButton?.className ?? '',
    activeText: activeButton?.textContent ?? '',
    activeHasIcon: activeButton?.querySelector('svg') !== null,
    ...extra
  })
}

export function botBar(activeTab: ActiveRightSidebarTab, items = BOT_ITEMS): React.JSX.Element {
  return <MotionBar width={440} activeTab={activeTab} items={items} isBotPage />
}

export async function rapidMotionSwitchEvidence(frame: HTMLElement): Promise<void> {
  const before = snapshotButtons(frame)
  await clickActivityItem(frame, 'bot-connectors')
  await new Promise((resolve) => setTimeout(resolve, 60))
  const mid = {
    indicator: indicatorSnapshot(frame),
    animations: readAnimationEvidence(runningFixtureAnimations())
  }
  await clickActivityItem(frame, 'explorer')
  const second = {
    indicator: indicatorSnapshot(frame),
    animations: readAnimationEvidence(runningFixtureAnimations())
  }
  await waitForFixtureAnimations()
  recordMotionEvidence({
    clickedId: 'explorer',
    mid,
    second,
    indicator: indicatorSnapshot(frame),
    anchor: anchorSnapshot(frame),
    before,
    after: snapshotButtons(frame)
  })
}

export async function resizeMotionEvidence(frame: HTMLElement): Promise<void> {
  await clickActivityItem(frame, 'bot-connectors')
  await waitForFixtureAnimations()
  const beforeResize = { indicator: indicatorSnapshot(frame), anchor: anchorSnapshot(frame) }
  const first = frame.querySelector<HTMLButtonElement>('[data-activity-item-id="bot-activity"]')
  if (first) {
    first.style.minWidth = '150px'
    first.style.paddingLeft = '28px'
  }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  await new Promise((resolve) => setTimeout(resolve, 40))
  recordMotionEvidence({
    clickedId: 'bot-connectors',
    beforeResize,
    indicator: indicatorSnapshot(frame),
    anchor: anchorSnapshot(frame),
    after: snapshotButtons(frame)
  })
}
