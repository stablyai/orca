// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  useBotGroupExpandedPosts,
  useBotGroupTurnRows,
  useMeasuredBotGroupTurnRows,
  useBotGroupTurnRowsOwner,
  type BotGroupTurnRowsOwner
} from './use-bot-group-turn-rows'

const call = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', () => ({ callBotRpc: call }))

type PendingRead = {
  signal: AbortSignal
  resolve: (value: { items: AgentJournalRenderItem[] }) => void
}
const reads: PendingRead[] = []
const turn = {
  operationId: 'turn',
  botId: 'bot',
  botName: 'Bot',
  avatar: null,
  agent: 'claude',
  sessionId: 'session'
} as const satisfies BotGroupMessage['turns'][number]
const journalItems: AgentJournalRenderItem[] = []

function Post({
  owner,
  id,
  hostId = 'local',
  threadId,
  afterRender
}: {
  owner: BotGroupTurnRowsOwner
  id: string
  hostId?: ExecutionHostId
  threadId?: string
  afterRender?: (id: string) => void
}) {
  afterRender?.(id)
  const { expanded, items, toggleExpanded } = useMeasuredBotGroupTurnRows({
    hostId,
    groupId: 'group',
    threadId,
    operationId: turn.operationId,
    transcriptPostId: id,
    turnRowsOwner: owner,
    hasFrozenItems: false,
    journalItems
  })
  return (
    <button type="button" onClick={toggleExpanded}>
      {expanded ? 'expanded' : 'collapsed'}:{items.map((item) => item.itemId).join(',')}
    </button>
  )
}

function Room({
  show = true,
  scope = 'room',
  postId = 'post'
}: {
  show?: boolean
  scope?: string
  postId?: string
}) {
  const owner = useBotGroupTurnRowsOwner(scope, [{ id: postId, turns: [turn] }])
  return (
    <>
      {show ? <Post owner={owner} id={postId} /> : null}
      <ExpandedPosts owner={owner} />
    </>
  )
}

function ExpandedPosts({ owner }: { owner: BotGroupTurnRowsOwner }) {
  const pins = useBotGroupExpandedPosts(owner)
  return <output aria-label="Expanded posts">{pins.join(',')}</output>
}

function button() {
  return screen.getByRole('button')
}

async function finish(index: number, id: string) {
  await act(async () => {
    reads[index]!.resolve({
      items: [
        {
          itemId: id,
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: { kind: 'message', role: 'assistant', blocks: [] }
        }
      ]
    })
  })
}

beforeEach(() => {
  call.mockReset()
  reads.length = 0
  call.mockImplementation(
    (_host, _method, _params, { signal }: { signal: AbortSignal }) =>
      new Promise((resolve) => reads.push({ signal, resolve }))
  )
})

afterEach(cleanup)

it('keeps a paired thread turn read mounted locally across a hide and aborts it on actual unmount', async () => {
  function LegacyPost({ visible }: { visible: boolean }) {
    const { expanded, items, toggleExpanded } = useBotGroupTurnRows({
      hostId: 'runtime:host',
      groupId: 'group',
      threadId: 'thread',
      operationId: turn.operationId,
      hasFrozenItems: false,
      journalItems
    })
    return (
      <button type="button" hidden={!visible} onClick={toggleExpanded}>
        {expanded ? 'expanded' : 'collapsed'}:{items.map((item) => item.itemId).join(',')}
      </button>
    )
  }
  const view = render(<LegacyPost visible />)
  fireEvent.click(button())
  const pending = reads[0]!
  expect(call).toHaveBeenCalledExactlyOnceWith(
    { hostId: 'runtime:host' },
    'bots.groups.turnRows',
    { groupId: 'group', threadId: 'thread', operationId: 'turn' },
    { signal: pending.signal, abortableLocal: true }
  )
  view.rerender(<LegacyPost visible={false} />)
  expect(pending.signal.aborted).toBe(false)
  view.rerender(<LegacyPost visible />)
  expect(button().textContent).toBe('expanded:')
  view.unmount()
  expect(pending.signal.aborted).toBe(true)
  await finish(0, 'late')
  render(<LegacyPost visible />)
  expect(button().textContent).toBe('collapsed:')
})

it('keeps an expanded turn and its pending rows when only its mounted post is removed', async () => {
  const view = render(<Room />)
  const pins = screen.getByRole('status', { name: 'Expanded posts' })
  expect(pins.textContent).toBe('')
  fireEvent.click(button())
  expect(button().textContent).toBe('expanded:')
  expect(pins.textContent).toBe('post')

  view.rerender(<Room show={false} />)
  expect(screen.queryByRole('button')).toBeNull()
  expect(pins.textContent).toBe('post')
  expect(reads[0]?.signal.aborted).toBe(false)
  await finish(0, 'replay')
  view.rerender(<Room />)
  expect(button().textContent).toBe('expanded:replay')

  fireEvent.click(button())
  expect(pins.textContent).toBe('')
  fireEvent.click(button())
  expect(pins.textContent).toBe('post')
  expect(button().textContent).toBe('expanded:replay')
  expect(reads).toHaveLength(1)
})

it('rejects a late read after collapse, without blocking a newer read', async () => {
  render(<Room />)
  fireEvent.click(button())
  fireEvent.click(button())
  expect(reads[0]?.signal.aborted).toBe(true)
  fireEvent.click(button())
  await finish(0, 'stale')
  expect(button().textContent).toBe('expanded:')
  await finish(1, 'current')
  expect(button().textContent).toBe('expanded:current')
})

it('aborts removed placements and closes reads when the room identity changes', async () => {
  const view = render(<Room />)
  fireEvent.click(button())
  view.rerender(<Room postId="detached" />)
  expect(reads[0]?.signal.aborted).toBe(true)
  expect(button().textContent).toBe('collapsed:')
  expect(screen.getByRole('status', { name: 'Expanded posts' }).textContent).toBe('')
  fireEvent.click(button())
  view.rerender(<Room scope="other" postId="detached" />)
  expect(reads[1]?.signal.aborted).toBe(true)
  await finish(0, 'old-placement')
  await finish(1, 'old-room')
  expect(button().textContent).toBe('collapsed:')
})

it('isolates simultaneous placements and hosts without notifying unrelated posts', async () => {
  const renders = vi.fn()
  const posts = [
    { id: 'a', turns: [turn] },
    { id: 'b', turns: [turn] }
  ]
  function BothRooms() {
    const local = useBotGroupTurnRowsOwner('local', posts)
    const remote = useBotGroupTurnRowsOwner('runtime:host', posts)
    return (
      <>
        <Post owner={local} id="a" afterRender={renders} />
        <Post owner={local} id="b" afterRender={renders} />
        <Post owner={remote} id="a" hostId="runtime:host" threadId="thread" />
      </>
    )
  }
  render(<BothRooms />)
  const [first, sibling, remote] = screen.getAllByRole('button')
  renders.mockClear()
  fireEvent.click(first!)
  expect(sibling?.textContent).toBe('collapsed:')
  expect(remote?.textContent).toBe('collapsed:')
  expect(renders.mock.calls).not.toContainEqual(['b'])

  fireEvent.click(remote!)
  expect(call).toHaveBeenNthCalledWith(
    1,
    { hostId: 'local' },
    'bots.groups.turnRows',
    { groupId: 'group', operationId: 'turn' },
    { signal: reads[0]?.signal, abortableLocal: true }
  )
  expect(call).toHaveBeenNthCalledWith(
    2,
    { hostId: 'runtime:host' },
    'bots.groups.turnRows',
    { groupId: 'group', threadId: 'thread', operationId: 'turn' },
    { signal: reads[1]?.signal, abortableLocal: true }
  )

  await finish(1, 'remote')
  expect(first?.textContent).toBe('expanded:')
  expect(remote?.textContent).toBe('expanded:remote')
  await finish(0, 'local')
  expect(first?.textContent).toBe('expanded:local')
  expect(sibling?.textContent).toBe('collapsed:')
})
