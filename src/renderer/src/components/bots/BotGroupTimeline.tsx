import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { BotGroupRoomViewport } from './use-bot-transcript-follow'
import { useBotGroupExpandedPosts, type BotGroupTurnRowsOwner } from './use-bot-group-turn-rows'
import { useBotGroupTimelineWindow } from './use-bot-group-timeline-window'
import { useBotGroupTimelineInput, useBotGroupTimelineLease } from './use-bot-group-timeline-lease'
import {
  createBotGroupTimelineElements,
  type BotGroupTimelineElements
} from './bot-group-timeline-elements'

export function BotGroupTimelinePost({
  children,
  measurement
}: {
  children: ReactNode
  measurement?: { elements: BotGroupTimelineElements; key: string }
}): React.JSX.Element {
  const elements = measurement?.elements
  const key = measurement?.key
  const ref = useCallback(
    (element: HTMLDivElement | null) =>
      element && elements && key !== undefined ? elements.attach(key, element) : undefined,
    [elements, key]
  )
  return (
    <div ref={elements ? ref : undefined} className="space-y-5 empty:hidden">
      {children}
    </div>
  )
}

export function renderBotGroupTimeline<Post extends { id: string }>(
  posts: readonly Post[],
  renderPost: (post: Post) => ReactNode
): ReactNode {
  return posts.map((post) => (
    <div key={post.id} className="space-y-5 empty:hidden">
      {renderPost(post)}
    </div>
  ))
}

export function MeasuredBotGroupTimeline<Post extends { id: string }>({
  posts,
  renderPost,
  viewport,
  active,
  complete,
  turnRowsOwner
}: {
  posts: readonly Post[]
  renderPost: (post: Post) => ReactNode
  viewport: BotGroupRoomViewport
  active: boolean
  complete: boolean
  turnRowsOwner?: BotGroupTurnRowsOwner
}) {
  const keys = useMemo(() => posts.map((post) => post.id), [posts])
  const [, attach] = useState(false)
  // Parent DOM refs attach after this child's first layout effect.
  useEffect(() => attach(true), [])
  const [elements] = useState(createBotGroupTimelineElements)
  const lease = useBotGroupTimelineLease()
  const full = complete || lease.compatibility !== null
  const pinnedPosts = useBotGroupExpandedPosts(turnRowsOwner)
  const pins = new Set([...lease.pins, ...pinnedPosts])
  const { range, startSpacer, endSpacer, holdReadingRow, cancelCorrection } =
    useBotGroupTimelineWindow({ keys, complete: full, pins, viewport, elements })
  useBotGroupTimelineInput({
    lease,
    viewport,
    elements,
    startSpacer,
    endSpacer,
    complete: full,
    active,
    holdReadingRow,
    cancelCorrection
  })
  return (
    <>
      {range.before !== undefined ? (
        <div ref={startSpacer} aria-hidden style={{ height: range.before, userSelect: 'none' }} />
      ) : null}
      {posts.slice(range.start, range.end).map((post) => (
        <BotGroupTimelinePost key={post.id} measurement={{ elements, key: post.id }}>
          {renderPost(post)}
        </BotGroupTimelinePost>
      ))}
      {range.after !== undefined ? (
        <div ref={endSpacer} aria-hidden style={{ height: range.after, userSelect: 'none' }} />
      ) : null}
      {/* Keep the preceding child's space-y margin when a hidden DOM tail was omitted. */}
      {range.omittedHiddenTail ? <div hidden aria-hidden /> : null}
    </>
  )
}
