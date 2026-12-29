import { useCallback, useRef, useSyncExternalStore } from 'react'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { getSharedNowClock, useNowSnapshot } from '@/lib/window-activity/use-now'
import type { WorkerDockRowView } from './WorkerDockRow'

const headers = new Map<Element, (shown: boolean) => void>()
let observer: IntersectionObserver | undefined

function subscribeElapsed(label: HTMLElement, notify: () => void) {
  const clock = getSharedNowClock(1_000)
  if (typeof IntersectionObserver !== 'function') {
    return clock.subscribe(notify)
  }
  // Observe the whole header so even a sliver of a row keeps its time current.
  const header = label.closest('[data-worker-dock-open]') ?? label
  observer ??= new IntersectionObserver(
    (entries) => {
      // Subscribe arrivals first so a page jump never restarts the shared clock.
      const changes = new Map(entries.map((entry) => [entry.target, entry.intersectionRatio > 0]))
      for (const [target, shown] of changes) {
        if (shown) {
          headers.get(target)?.(true)
        }
      }
      for (const [target, shown] of changes) {
        if (!shown) {
          headers.get(target)?.(false)
        }
      }
    },
    { threshold: Number.EPSILON }
  )
  let stop: (() => void) | undefined
  headers.set(header, (shown) => {
    if (shown && !stop) {
      stop = clock.subscribe(notify)
      // Catch up on reveal without rendering on every scroll boundary.
      notify()
    } else if (!shown) {
      stop?.()
      stop = undefined
    }
  })
  observer.observe(header)
  return () => {
    stop?.()
    observer?.unobserve(header)
    headers.delete(header)
    if (!headers.size) {
      observer?.disconnect()
      observer = undefined
    }
  }
}

function DockElapsed({ startedAt, visible }: { startedAt: number; visible: boolean }) {
  const t = useTranslate()
  const label = useRef<HTMLSpanElement>(null)
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!visible || !label.current) {
        return () => {}
      }
      return subscribeElapsed(label.current, notify)
    },
    [visible]
  )
  const read = getSharedNowClock(1_000).getSnapshot
  const now = useSyncExternalStore(subscribe, read, read)
  return (
    <span ref={label}>{formatNativeChatDuration(Math.max(0, (now - startedAt) / 1000), t)}</span>
  )
}

/** How long running work has run, or how long ago anything else reached its state. */
export function WorkerDockRowTime({
  row,
  visible
}: {
  row: WorkerDockRowView
  visible: boolean
}): React.JSX.Element | null {
  const locale = useIntlLocale()
  const elapsed = row.state === 'running' && row.startedAt !== null
  const at = elapsed ? row.startedAt : row.changedAt
  const ago = useNowSnapshot(
    30_000,
    (now) =>
      at === null || elapsed ? '' : formatUiRelativeTime(Math.min(0, at - now), locale, now),
    visible && at !== null && !elapsed
  )
  return at === null ? null : (
    <span className="tabular-nums" title={new Date(at).toLocaleString(locale)}>
      {elapsed ? <DockElapsed startedAt={at} visible={visible} /> : ago}
    </span>
  )
}
