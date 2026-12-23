import React, {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { usePluginPanels } from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  moveFocusOutOfPluginFrames,
  refuseFocusWhile
} from '../../plugins/frames/plugin-frame-focus'
import {
  evictHiddenPluginPanel,
  nextPluginPanelRetentionExpiry,
  NO_SPLIT_RETAINED_PLUGIN_PANELS,
  PLUGIN_PANEL_RETAIN_LIMIT,
  reconcileSplitPluginPanelRetention,
  type PluginPanelHostSlot,
  type SplitPluginPanelRetention
} from './plugin-panel-retention'

const PluginPanel = lazy(() => import('./PluginPanel'))

// Why monotonic: a wall clock stepped back would keep a hidden panel past its time-to-live.
const monotonicNow = (): number => performance.now()

/** Hides in place: Electron destroys a `<webview>` guest whose element is moved or detached. */
function setSlotHidden(slot: HTMLElement, hidden: boolean): void {
  slot.style.display = hidden ? 'none' : ''
  slot.inert = hidden
  if (hidden) {
    slot.setAttribute('aria-hidden', 'true')
  } else {
    slot.removeAttribute('aria-hidden')
  }
}

type PluginPanelSlotProps = {
  tabKey: string
  visible: boolean
  onEvict: (tabKey: string) => void
}

function PluginPanelSlot({ tabKey, visible, onEvict }: PluginPanelSlotProps): React.JSX.Element {
  const slotRef = useRef<HTMLDivElement | null>(null)
  const visibleRef = useRef(visible)
  // Why layout and imperative: focus must leave the frame before it hides, all before paint.
  useLayoutEffect(() => {
    visibleRef.current = visible
    const slot = slotRef.current
    if (!slot) {
      return
    }
    if (!visible) {
      moveFocusOutOfPluginFrames(slot)
    }
    setSlotHidden(slot, !visible)
  }, [visible])
  useEffect(() => {
    const slot = slotRef.current
    return slot ? refuseFocusWhile(slot, () => !visibleRef.current) : undefined
  }, [])
  const evict = useCallback(() => onEvict(tabKey), [onEvict, tabKey])
  return (
    <div
      ref={slotRef}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
      // Bot panel rows open their hover cards outside this rect's left edge, covering nothing in it.
      data-right-sidebar-panel={visible ? '' : undefined}
      // `orca plugin shot` captures exactly this rect, so only the shown panel carries it.
      data-plugin-panel-surface={visible ? tabKey : undefined}
    >
      <Suspense fallback={null}>
        <PluginPanel tabKey={tabKey} visible={visible} onEvict={evict} />
      </Suspense>
    </div>
  )
}

export type RetainedPluginPanelHostState = {
  slots: readonly string[]
  shownTabKey: string | null
  onEvict: (tabKey: string) => void
}

function buildSlotKeys(
  retention: SplitPluginPanelRetention,
  slot: PluginPanelHostSlot,
  shownTabKey: string | null,
  otherShownTabKey: string | null,
  retainable: (tabKey: string) => boolean
): string[] {
  // Until the layout effect reconciles: drop panels that may not stay or moved slots, and append the shown one last.
  const slots = retention
    .filter((entry) => entry.slot === slot)
    .map((entry) => entry.tabKey)
    .filter(
      (tabKey) => tabKey === shownTabKey || (tabKey !== otherShownTabKey && retainable(tabKey))
    )
  if (shownTabKey !== null && !slots.includes(shownTabKey)) {
    slots.push(shownTabKey)
  }
  return slots
}

/**
 * Shares one window-wide hidden-panel retention budget and expiry timer across both split hosts so
 * closing a split sidebar never retains more than `PLUGIN_PANEL_RETAIN_LIMIT` hidden frames.
 */
export function useRetainedPluginPanelHosts({
  primaryShownTabKey,
  secondaryShownTabKey,
  now = monotonicNow
}: {
  primaryShownTabKey: string | null
  secondaryShownTabKey: string | null
  /** Monotonic milliseconds; injectable for tests. */
  now?: () => number
}): {
  primary: RetainedPluginPanelHostState
  secondary: RetainedPluginPanelHostState
} {
  const panels = usePluginPanels()
  const retainable = useMemo(() => {
    const keys = new Set<string>(
      PLUGIN_PANEL_RETAIN_LIMIT > 0
        ? panels.filter((panel) => panel.retainWhenHidden === true).map((panel) => panel.tabKey)
        : []
    )
    return (tabKey: string): boolean => keys.has(tabKey)
  }, [panels])
  const effectiveSecondaryShown =
    secondaryShownTabKey !== null && secondaryShownTabKey !== primaryShownTabKey
      ? secondaryShownTabKey
      : null
  const [retention, setRetention] = useState<SplitPluginPanelRetention>(
    NO_SPLIT_RETAINED_PLUGIN_PANELS
  )
  // Bumped each time the expiry timer fires, so the timer always rearms for whatever is left.
  const [expiryChecks, setExpiryChecks] = useState(0)

  // Why layout: a newly hidden panel must be stamped via now() (and the shared cap applied) before paint.
  useLayoutEffect(() => {
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- stamping hiddenAt via monotonic now() cannot run during render
    setRetention((previous) =>
      reconcileSplitPluginPanelRetention(previous, {
        primaryShown: primaryShownTabKey,
        secondaryShown: effectiveSecondaryShown,
        retainable,
        now: now()
      })
    )
  }, [effectiveSecondaryShown, now, primaryShownTabKey, retainable])

  useEffect(() => {
    const expiresAt = nextPluginPanelRetentionExpiry(retention)
    if (expiresAt === null) {
      return
    }
    const timer = setTimeout(
      () => {
        setRetention((previous) =>
          reconcileSplitPluginPanelRetention(previous, {
            primaryShown: primaryShownTabKey,
            secondaryShown: effectiveSecondaryShown,
            retainable,
            now: now()
          })
        )
        // A timer can fire before the clock reaches the deadline, leaving the state unchanged.
        setExpiryChecks((checks) => checks + 1)
      },
      Math.max(0, expiresAt - now())
    )
    return () => clearTimeout(timer)
  }, [effectiveSecondaryShown, expiryChecks, now, primaryShownTabKey, retainable, retention])

  const onEvict = useCallback(
    (tabKey: string) => setRetention((previous) => evictHiddenPluginPanel(previous, tabKey)),
    []
  )

  return {
    primary: {
      slots: buildSlotKeys(
        retention,
        'primary',
        primaryShownTabKey,
        effectiveSecondaryShown,
        retainable
      ),
      shownTabKey: primaryShownTabKey,
      onEvict
    },
    secondary: {
      slots: buildSlotKeys(
        retention,
        'secondary',
        effectiveSecondaryShown,
        primaryShownTabKey,
        retainable
      ),
      shownTabKey: effectiveSecondaryShown,
      onEvict
    }
  }
}

export function RetainedPluginPanelHost({
  host
}: {
  host: RetainedPluginPanelHostState
}): React.JSX.Element | null {
  if (host.slots.length === 0) {
    return null
  }
  return (
    <>
      {host.slots.map((tabKey) => (
        <PluginPanelSlot
          key={tabKey}
          tabKey={tabKey}
          visible={tabKey === host.shownTabKey}
          onEvict={host.onEvict}
        />
      ))}
    </>
  )
}

/**
 * The shown plugin panel, plus hidden ones whose manifest set `whenHidden: "keep"`, each in its own
 * slot keyed by tab so one plugin's frame never serves another. Mounted outside the sidebar's
 * open/closed switch so closing the sidebar hides a kept panel instead of unmounting it.
 */
export function RetainedPluginPanels({
  shownTabKey,
  now = monotonicNow
}: {
  /** The plugin panel tab to show, or null while none is shown. */
  shownTabKey: string | null
  /** Monotonic milliseconds; injectable for tests. */
  now?: () => number
}): React.JSX.Element | null {
  const { primary } = useRetainedPluginPanelHosts({
    primaryShownTabKey: shownTabKey,
    secondaryShownTabKey: null,
    now
  })
  return <RetainedPluginPanelHost host={primary} />
}
