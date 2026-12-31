import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isPluginTaskSourceId, type PluginTaskSourceId } from '#shared/work-items/task-providers'
import {
  moveFocusOutOfPluginFrames,
  refuseFocusWhile
} from '../../plugins/frames/plugin-frame-focus'
import {
  evictHiddenPluginPanel,
  nextPluginPanelRetentionExpiry,
  NO_RETAINED_PLUGIN_PANELS,
  PLUGIN_PANEL_RETAIN_LIMIT,
  reconcilePluginPanelRetention,
  type PluginPanelRetention
} from '../../right-sidebar/plugin-panels/plugin-panel-retention'
import type { TaskPageGroups } from '../task-page-groups'
import { PluginTaskSourceView } from './PluginTaskSourceView'

// Why monotonic: a wall clock stepped back would keep a hidden task source past its TTL.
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

type PluginTaskSourceSlotProps = {
  sourceKey: PluginTaskSourceId
  visible: boolean
  groups: Pick<TaskPageGroups, 'listOptions' | 'repoScope' | 'sourceState'>
  onEvict: (sourceKey: string) => void
}

function PluginTaskSourceSlot({
  sourceKey,
  visible,
  groups,
  onEvict
}: PluginTaskSourceSlotProps): React.JSX.Element {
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
  const evict = useCallback(() => onEvict(sourceKey), [onEvict, sourceKey])
  return (
    <div
      ref={slotRef}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      data-plugin-task-source-surface={visible ? sourceKey : undefined}
    >
      <PluginTaskSourceView
        sourceKey={sourceKey}
        visible={visible}
        groups={groups}
        onEvict={evict}
      />
    </div>
  )
}

/**
 * The shown plugin task source, plus hidden ones whose manifest set `whenHidden: "keep"`, each
 * in its own slot keyed by source so switching sources hides kept frames instead of unmounting.
 */
export function RetainedPluginTaskSources({
  shownSourceKey,
  groups,
  now = monotonicNow
}: {
  shownSourceKey: PluginTaskSourceId | null
  groups: Pick<TaskPageGroups, 'listOptions' | 'repoScope' | 'sourceState'>
  now?: () => number
}): React.JSX.Element | null {
  const { pluginTaskSources } = groups.listOptions
  const retainable = useMemo(() => {
    const keys = new Set<string>(
      PLUGIN_PANEL_RETAIN_LIMIT > 0
        ? pluginTaskSources
            .filter((source) => source.retainWhenHidden === true)
            .map((source) => source.sourceKey)
        : []
    )
    return (sourceKey: string): boolean => keys.has(sourceKey)
  }, [pluginTaskSources])
  const [retention, setRetention] = useState<PluginPanelRetention>(() =>
    reconcilePluginPanelRetention(NO_RETAINED_PLUGIN_PANELS, {
      shown: shownSourceKey,
      retainable,
      now: now()
    })
  )
  const [expiryChecks, setExpiryChecks] = useState(0)
  const [prevSync, setPrevSync] = useState({ shownSourceKey, retainable })

  if (prevSync.shownSourceKey !== shownSourceKey || prevSync.retainable !== retainable) {
    setPrevSync({ shownSourceKey, retainable })
    const nextRetention = reconcilePluginPanelRetention(retention, {
      shown: shownSourceKey,
      retainable,
      now: now()
    })
    if (nextRetention !== retention) {
      setRetention(nextRetention)
    }
  }

  useEffect(() => {
    const expiresAt = nextPluginPanelRetentionExpiry(retention)
    if (expiresAt === null) {
      return
    }
    const timer = setTimeout(
      () => {
        setRetention((previous) =>
          reconcilePluginPanelRetention(previous, { shown: shownSourceKey, retainable, now: now() })
        )
        setExpiryChecks((checks) => checks + 1)
      },
      Math.max(0, expiresAt - now())
    )
    return () => clearTimeout(timer)
  }, [expiryChecks, now, retainable, retention, shownSourceKey])

  const onEvict = useCallback(
    (sourceKey: string) => setRetention((previous) => evictHiddenPluginPanel(previous, sourceKey)),
    []
  )

  const slots: PluginTaskSourceId[] = []
  for (const entry of retention) {
    if (
      isPluginTaskSourceId(entry.tabKey) &&
      (entry.tabKey === shownSourceKey || retainable(entry.tabKey))
    ) {
      slots.push(entry.tabKey)
    }
  }
  if (shownSourceKey !== null && !slots.includes(shownSourceKey)) {
    slots.push(shownSourceKey)
  }
  if (slots.length === 0) {
    return null
  }
  return (
    <>
      {slots.map((sourceKey) => (
        <PluginTaskSourceSlot
          key={sourceKey}
          sourceKey={sourceKey}
          visible={sourceKey === shownSourceKey}
          groups={groups}
          onEvict={onEvict}
        />
      ))}
    </>
  )
}
