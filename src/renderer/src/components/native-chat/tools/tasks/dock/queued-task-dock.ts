import {
  createContext,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import {
  queuedTaskReview,
  type QueuedTaskReview
} from '#shared/agent-session/view/structured-session-background-tasks-view'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { WorkerDockRowView } from './WorkerDockRow'
import { workerDockCanStop } from './worker-dock-stop-check'
import { focusWorkerDockPaneEditor } from './worker-dock-focus-return'

type Toggle = (button: HTMLButtonElement, by: 'pointer' | 'key') => void
export const QueuedTaskDockContext = createContext<{
  review: QueuedTaskReview | undefined
  toggle: RefObject<Toggle | null>
} | null>(null)
export const ReviewingTasks = createContext<ReadonlySet<string> | undefined>(undefined)

export function useQueuedTaskDock(
  agent: string | false,
  { reviewRoster: roster }: { reviewRoster: Parameters<typeof queuedTaskReview>[1] },
  { cards }: { cards: readonly { waitsForBackgroundTasks?: boolean }[] }
) {
  const review = useMemo(
    () =>
      agent && roster && cards.some((card) => card.waitsForBackgroundTasks)
        ? queuedTaskReview(agent, roster)
        : undefined,
    [agent, roster, cards]
  )
  const toggle = useRef<Toggle | null>(null)
  return useMemo(() => ({ review, toggle }), [review])
}

export function isHoldingTask(
  row: WorkerDockRowView | undefined,
  ids?: ReadonlySet<string>
): row is WorkerDockRowView {
  return !!row && row.kind !== 'worker' && !row.ended && ids?.has(row.dispatchId) === true
}

export function useTaskReviewOpener(
  {
    expanded,
    onExpandedChange: setExpanded,
    rows
  }: {
    expanded: boolean
    onExpandedChange: (open: boolean) => void
    rows: ReadonlyMap<string, WorkerDockRowView>
  },
  hover: { press: (by: 'pointer' | 'key') => boolean; pin: () => void },
  items: readonly { id: string }[],
  focusRow: (index: number) => void,
  pill: RefObject<HTMLButtonElement | null>
) {
  const dock = useContext(QueuedTaskDockContext)
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null)
  const ids = dock?.review?.ids
  if (opener && !expanded) {
    setOpener(null)
  }
  const restore = () => {
    if (opener && !opener.isConnected) {
      focusWorkerDockPaneEditor(pill.current?.closest('[data-native-chat-root]'))
    } else {
      ;(opener ?? pill.current)?.focus()
    }
  }
  const toggle: Toggle = useLatestHandler((button: HTMLButtonElement, by: 'pointer' | 'key') => {
    if (expanded && opener) {
      setExpanded(false)
      restore()
      return
    }
    if (expanded) {
      hover.pin()
    } else {
      hover.press(by)
    }
    setOpener(button)
    setExpanded(true)
  })
  useImperativeHandle(ids ? dock?.toggle : null, () => toggle, [toggle])
  useLayoutEffect(() => {
    if (!opener) {
      return undefined
    }
    opener.setAttribute('aria-expanded', String(expanded))
    return () => opener.setAttribute('aria-expanded', 'false')
  }, [opener, expanded])
  const focusTask = useLatestHandler(() => {
    let first = -1
    for (let i = 0; i < items.length; i++) {
      const row = rows.get(items[i].id)
      if (!isHoldingTask(row, ids)) {
        continue
      }
      if (workerDockCanStop(row)) {
        return focusRow(i)
      }
      if (first < 0) {
        first = i
      }
    }
    if (first >= 0) {
      focusRow(first)
    } else {
      pill.current?.focus()
    }
  })
  useLayoutEffect(() => {
    if (opener && expanded) {
      focusTask()
    }
  }, [opener, expanded, focusTask])
  return { restore, reviewing: opener && expanded ? ids : undefined }
}
