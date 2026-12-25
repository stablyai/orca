import { createContext, useCallback, useContext, useRef, useSyncExternalStore } from 'react'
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

/** Client minus host clock (ms) for dock row ages on paired hosts; 0 locally or on older hosts. */
export const WorkerDockHostClockContext = createContext(0)

/** How long running work has run, or how long ago anything else reached its state. */
export function WorkerDockRowTime({
  row,
  visible,
  hostClockOffsetMs
}: {
  row: WorkerDockRowView
  visible: boolean
  hostClockOffsetMs?: number
}): React.JSX.Element | null {
  const locale = useIntlLocale()
  const contextClockOffsetMs = useContext(WorkerDockHostClockContext)
  const clockOffsetMs = hostClockOffsetMs ?? contextClockOffsetMs
  // Orchestration workers run multiple turns per dispatch, so running time anchors on the current
  // visible state / turn start (`changedAt`), falling back to `startedAt`.
  const runningAt = row.kind === 'worker' ? (row.changedAt ?? row.startedAt) : row.startedAt
  const elapsed = row.state === 'running' && runningAt !== null
  const at = elapsed ? runningAt : row.changedAt
  const localAt = at === null ? null : at + clockOffsetMs
  const ago = useNowSnapshot(
    30_000,
    (now) =>
      localAt === null || elapsed ? '' : formatUiRelativeTime(Math.min(0, localAt - now), locale),
    visible && localAt !== null && !elapsed
  )
  return localAt === null ? null : (
    <span className="tabular-nums" title={new Date(localAt).toLocaleString(locale)}>
      {elapsed ? <DockElapsed startedAt={localAt} visible={visible} /> : ago}
    </span>
  )
}
