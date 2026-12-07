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
} from '../../plugins/frames/plugin-frame-element'
import type { PluginPanelEvictionReason } from '../../../../../shared/plugins/frames/plugin-panel-eviction'
import { reportPluginPanelEviction } from './health/plugin-panel-eviction-report'
import {
  evictedPluginPanels,
  evictHiddenPluginPanel,
  nextPluginPanelRetentionExpiry,
  NO_RETAINED_PLUGIN_PANELS,
  PLUGIN_PANEL_RETAIN_LIMIT,
  reconcilePluginPanelRetention,
  type PluginPanelRetention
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
  onEvict: (tabKey: string, reason: PluginPanelEvictionReason) => void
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
  const evict = useCallback(
    (reason: PluginPanelEvictionReason) => onEvict(tabKey, reason),
    [onEvict, tabKey]
  )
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
  const panels = usePluginPanels()
  const retainable = useMemo(() => {
    const keys = new Set<string>(
      PLUGIN_PANEL_RETAIN_LIMIT > 0
        ? panels.filter((panel) => panel.retainWhenHidden === true).map((panel) => panel.tabKey)
        : []
    )
    return (tabKey: string): boolean => keys.has(tabKey)
  }, [panels])
  const [retention, setRetention] = useState<PluginPanelRetention>(NO_RETAINED_PLUGIN_PANELS)
  // Bumped each time the expiry timer fires, so the timer always rearms for whatever is left.
  const [expiryChecks, setExpiryChecks] = useState(0)

  // Why layout: a newly hidden panel must be stamped (and the cap applied) before paint.
  useLayoutEffect(() => {
    setRetention((previous) =>
      reconcilePluginPanelRetention(previous, { shown: shownTabKey, retainable, now: now() })
    )
  }, [now, retainable, shownTabKey])

  useEffect(() => {
    const expiresAt = nextPluginPanelRetentionExpiry(retention)
    if (expiresAt === null) {
      return
    }
    const timer = setTimeout(
      () => {
        setRetention((previous) =>
          reconcilePluginPanelRetention(previous, { shown: shownTabKey, retainable, now: now() })
        )
        // A timer can fire before the clock reaches the deadline, leaving the state unchanged.
        setExpiryChecks((checks) => checks + 1)
      },
      Math.max(0, expiresAt - now())
    )
    return () => clearTimeout(timer)
  }, [expiryChecks, now, retainable, retention, shownTabKey])

  // Why a ref: a panel names its own reason as it asks to close; the log effect below reads it.
  const evictionReasons = useRef(new Map<string, PluginPanelEvictionReason>())
  const onEvict = useCallback((tabKey: string, reason: PluginPanelEvictionReason) => {
    evictionReasons.current.set(tabKey, reason)
    setRetention((previous) => evictHiddenPluginPanel(previous, tabKey))
  }, [])

  // Why after commit: a state updater may run twice, so the log diffs what was committed.
  const loggedRetention = useRef(retention)
  useEffect(() => {
    const previous = loggedRetention.current
    loggedRetention.current = retention
    if (previous === retention) {
      return
    }
    const reasons = evictionReasons.current
    for (const eviction of evictedPluginPanels(previous, retention, {
      retainable,
      now: now(),
      reasons
    })) {
      reportPluginPanelEviction(eviction.tabKey, eviction.reason)
    }
    // Keep only reasons for panels still hidden: a panel's own effect can name one in the same
    // flush, just before this runs, for a close that commits next.
    for (const tabKey of [...reasons.keys()]) {
      if (!retention.some((entry) => entry.tabKey === tabKey && entry.hiddenAt !== null)) {
        reasons.delete(tabKey)
      }
    }
  }, [now, retainable, retention])

  // Until the layout effect reconciles: drop panels that may not stay, and add the shown one last
  // (appending never moves a mounted slot).
  const slots = retention
    .map((entry) => entry.tabKey)
    .filter((tabKey) => tabKey === shownTabKey || retainable(tabKey))
  if (shownTabKey !== null && !slots.includes(shownTabKey)) {
    slots.push(shownTabKey)
  }
  if (slots.length === 0) {
    return null
  }
  return (
    <>
      {slots.map((tabKey) => (
        <PluginPanelSlot
          key={tabKey}
          tabKey={tabKey}
          visible={tabKey === shownTabKey}
          onEvict={onEvict}
        />
      ))}
    </>
  )
}
