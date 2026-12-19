// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { BotItem, BotItemStatus } from '../../../../../shared/bots/bot-items'
import type { botItemsNoticeParts } from '../../../../../shared/bots/bot-items-notice-parts'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  botItemNowStatus,
  useBotItemNowStatus,
  useResolvedAskMessageIds
} from './bot-item-live-read'
import { NativeChatBotNeedsYouCards } from './NativeChatBotNeedsYouCard'

const BOT = { hostId: 'local' as const, id: 'bot-1' }

const host = vi.hoisted(
  (): {
    status: BotItemStatus
    waitingAsk?: string
    byUid: Record<
      string,
      { status: BotItemStatus; waitingAsk?: string; lastEventId?: string; fail?: boolean }
    >
    reads: { uid: string; page: unknown }[]
    // While set, each read waits here until the test lets it land.
    held: (() => void)[] | null
    noticeParses: number
  } => ({
    status: 'needs_you',
    waitingAsk: 'e4',
    byUid: {},
    reads: [],
    held: null,
    noticeParses: 0
  })
)

vi.mock('@/components/bots/bot-workspace', () => ({
  useBotForChat: () => BOT,
  useBotGroupForWorkspace: () => null
}))
vi.mock('@/components/bots/items/bot-item-open', () => ({ openBotItem: vi.fn() }))
vi.mock('@/components/bots/items/use-bot-items', () => ({
  // An Items list read, which carries no waiting ask.
  botItemLastRead: (_bot: unknown, uid: string) => readItem({ uid, status: 'working' }),
  showBotItem: (_bot: unknown, uid: string, page: unknown) => {
    host.reads.push({ uid, page })
    const entry = host.byUid[uid]
    const status = entry?.status ?? host.status
    const waitingAsk = entry ? entry.waitingAsk : host.waitingAsk
    const lastEventId = entry?.lastEventId ?? `e${host.reads.length + 10}`
    const fail = entry?.fail === true
    const shown = { item: readItem({ uid, status, waitingAsk, lastEventId }), events: [] }
    const held = host.held
    if (held) {
      return new Promise((resolve, reject) =>
        held.push(() => (fail ? reject(new Error('offline')) : resolve(shown)))
      )
    }
    return fail ? Promise.reject(new Error('offline')) : Promise.resolve(shown)
  }
}))

vi.mock('../../../../../shared/bots/bot-items-notice-parts', async (importOriginal) => {
  const actual = await importOriginal<{ botItemsNoticeParts: typeof botItemsNoticeParts }>()
  return {
    ...actual,
    botItemsNoticeParts: (...args: Parameters<typeof botItemsNoticeParts>) => {
      host.noticeParses += 1
      return actual.botItemsNoticeParts(...args)
    }
  }
})

function readItem(fields: Pick<BotItem, 'uid' | 'status'> & Partial<BotItem>): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card reads only the item's status, the ask it waits on and its newest event.
  return { question: null, ...fields } as BotItem
}

afterEach(() => {
  cleanup()
  host.status = 'needs_you'
  host.waitingAsk = 'e4'
  host.byUid = {}
  host.reads = []
  host.held = null
  host.noticeParses = 0
})

// Reads are shared for the session, so each test asks about its own item.
let asked = 0
function newItemUid(): string {
  asked += 1
  return `item-${asked}`
}

function readsOf(uid: string): unknown[] {
  return host.reads.filter((read) => read.uid === uid).map((read) => read.page)
}

function itemsNotice(uids: string[]): void {
  act(() => emitBotsChangedWindowEvent('local', { kinds: ['items'], itemUids: { 'bot-1': uids } }))
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function landHeldRead(): Promise<void> {
  host.held?.shift()?.()
  await settle()
}

it('switches from plain Needs you (always-visible arrow) to muted Answered (hover-only arrow) once answered, never showing live item status', async () => {
  const uid = newItemUid()
  const openMock = vi.mocked(openBotItem)
  openMock.mockClear()
  const { container, queryByText } = render(
    <NativeChatBotNeedsYouCards
      items={[{ uid, questionId: 'e4', question: 'Ship it?' }]}
      ownerBotId="bot-1"
    />,
    { wrapper: TooltipProvider }
  )
  await settle()
  expect(queryByText('Needs you')).not.toBeNull()
  expect(queryByText('Open')).toBeNull()
  const waitingRow = container.querySelector<HTMLButtonElement>('[data-bot-needs-you]')
  expect(waitingRow?.tagName).toBe('BUTTON')
  expect(waitingRow?.getAttribute('data-bot-needs-you-state')).toBe('waiting')
  expect(
    waitingRow
      ?.querySelector('[data-timeline-right-slot="open"]')
      ?.getAttribute('data-reveal-on-hover')
  ).toBe('false')
  fireEvent.click(waitingRow!)
  expect(openMock).toHaveBeenCalledWith(BOT, uid, 'bot-1')

  host.status = 'working'
  host.waitingAsk = undefined
  itemsNotice(['another-item'])
  await settle()
  expect(readsOf(uid)).toHaveLength(1)
  expect(queryByText('Needs you')).not.toBeNull()

  itemsNotice([uid])
  await settle()
  expect(queryByText('Needs you')).toBeNull()
  expect(queryByText('Answered')).not.toBeNull()
  expect(queryByText('In progress')).toBeNull()
  expect(container.textContent).toContain('Ship it?')
  const resolvedRow = container.querySelector<HTMLButtonElement>('[data-bot-needs-you]')
  expect(resolvedRow?.tagName).toBe('BUTTON')
  expect(resolvedRow?.getAttribute('data-bot-needs-you-state')).toBe('resolved')
  expect(
    resolvedRow
      ?.querySelector('[data-timeline-right-slot="open"]')
      ?.getAttribute('data-reveal-on-hover')
  ).toBe('true')
  fireEvent.click(resolvedRow!)
  expect(openMock).toHaveBeenCalledTimes(2)
})

it('follows the ask, not the status: a partly answered ask still waits, an older one asked again does not', async () => {
  const uid = newItemUid()
  host.status = 'working'
  const first = { uid, questionId: 'e4', question: 'Ship it?' }
  const { container, queryByText, rerender } = render(
    <NativeChatBotNeedsYouCards items={[first]} ownerBotId="bot-1" />,
    { wrapper: TooltipProvider }
  )
  // The Items tab's list read names no waiting ask, so the row waits for the host's own read.
  expect(queryByText('Answered')).toBeNull()
  await settle()
  expect(queryByText('Needs you')).not.toBeNull()

  host.status = 'needs_you'
  host.waitingAsk = 'e9'
  rerender(
    <NativeChatBotNeedsYouCards
      items={[first, { uid, questionId: 'e9', question: 'And docs?' }]}
      ownerBotId="bot-1"
    />
  )
  itemsNotice([uid])
  await settle()
  const [older, newer] = container.querySelectorAll('[data-bot-needs-you]')
  expect(older?.getAttribute('data-bot-needs-you-state')).toBe('resolved')
  expect(
    older?.querySelector('[data-timeline-right-slot="open"]')?.getAttribute('data-reveal-on-hover')
  ).toBe('true')
  expect(newer?.getAttribute('data-bot-needs-you-state')).toBe('waiting')
  expect(
    newer?.querySelector('[data-timeline-right-slot="open"]')?.getAttribute('data-reveal-on-hover')
  ).toBe('false')
})

it('decides by the status for a row whose note names no ask', async () => {
  const uid = newItemUid()
  host.waitingAsk = undefined
  const { queryByText } = render(
    <NativeChatBotNeedsYouCards items={[{ uid, question: 'Ship it?' }]} ownerBotId="bot-1" />,
    { wrapper: TooltipProvider }
  )
  await settle()
  expect(queryByText('Needs you')).not.toBeNull()

  host.status = 'working'
  itemsNotice([uid])
  await settle()
  expect(queryByText('Needs you')).toBeNull()
  expect(queryByText('Answered')).not.toBeNull()
  expect(queryByText('In progress')).toBeNull()
})

it('lands the newest read last: a notice during a read waits for it, then reads what came after', async () => {
  const uid = newItemUid()
  host.held = []
  const { queryByText } = render(
    <NativeChatBotNeedsYouCards
      items={[{ uid, questionId: 'e4', question: 'Ship it?' }]}
      ownerBotId="bot-1"
    />,
    { wrapper: TooltipProvider }
  )
  await settle()
  host.status = 'working'
  host.waitingAsk = undefined
  itemsNotice([uid])
  itemsNotice([uid])
  expect(readsOf(uid)).toHaveLength(1)

  // The read from before the answer lands first, then the one notice read after it.
  await landHeldRead()
  expect(queryByText('Needs you')).not.toBeNull()
  expect(readsOf(uid)).toEqual([{ newest: true }, { after: 'e11' }])
  await landHeldRead()
  expect(queryByText('Needs you')).toBeNull()
  expect(queryByText('Answered')).not.toBeNull()
  expect(readsOf(uid)).toHaveLength(2)
})

it('paints an answered ask from the last read when its row mounts again', async () => {
  const uid = newItemUid()
  const items = [{ uid, questionId: 'e4', question: 'Ship it?' }]
  host.status = 'working'
  host.waitingAsk = undefined
  const shown = render(<NativeChatBotNeedsYouCards items={items} ownerBotId="bot-1" />, {
    wrapper: TooltipProvider
  })
  await settle()
  expect(shown.queryByText('Answered')).not.toBeNull()
  shown.unmount()

  host.held = []
  const { queryByText } = render(<NativeChatBotNeedsYouCards items={items} ownerBotId="bot-1" />, {
    wrapper: TooltipProvider
  })
  expect(queryByText('Needs you')).toBeNull()
  expect(queryByText('Answered')).not.toBeNull()
  // It still reads again, for any change while no row showed it, and only what came after.
  expect(readsOf(uid)).toEqual([{ newest: true }, { after: 'e11' }])
})

it('reads an item once for every row that shows it', async () => {
  const uid = newItemUid()
  const items = [{ uid, questionId: 'e4', question: 'Ship it?' }]
  render(
    <>
      <NativeChatBotNeedsYouCards items={items} ownerBotId="bot-1" />
      <NativeChatBotNeedsYouCards items={items} ownerBotId="bot-1" />
    </>,
    { wrapper: TooltipProvider }
  )
  await settle()
  expect(readsOf(uid)).toHaveLength(1)

  itemsNotice([uid])
  await settle()
  expect(readsOf(uid)).toHaveLength(2)
})

it('reads only the named item when many items of one bot are shown, parsing the notice once', async () => {
  const items = Array.from({ length: 200 }, () => ({
    uid: newItemUid(),
    questionId: 'e4',
    question: 'Ship it?'
  }))
  render(<NativeChatBotNeedsYouCards items={items} ownerBotId="bot-1" />, {
    wrapper: TooltipProvider
  })
  await settle()
  expect(host.reads).toHaveLength(200)
  host.reads = []

  const uid = items[100]?.uid ?? ''
  itemsNotice([uid])
  await settle()
  expect(host.noticeParses).toBe(1)
  expect(host.reads.map((read) => read.uid)).toEqual([uid])
})

it('reads only mounted asks in a 150-ask transcript, skips folded asks on unnamed notices, and adds one read per new ask', async () => {
  const askMsg = (id: string, uid: string, questionId: string): NativeChatMessage => ({
    id,
    role: 'system',
    source: 'transcript',
    timestamp: 1,
    blocks: [],
    botItemNote: {
      noteId: id,
      by: 'bot',
      entries: [
        {
          uid,
          number: 1,
          title: `Item ${uid}`,
          status: 'working',
          event: 'commented',
          text: `Question ${id}?`,
          question: { id: questionId, text: `Question ${id}?` }
        },
        {
          uid,
          number: 1,
          title: `Item ${uid}`,
          status: 'needs_you',
          event: 'status',
          from: 'working',
          to: 'needs_you'
        }
      ]
    }
  })

  const uids = Array.from({ length: 150 }, () => newItemUid())
  const messages = uids.map((uid, index) => askMsg(`ask-${index}`, uid, `q-${index}`))
  const resolvedUid = uids[148]!
  const openUid = uids[149]!
  host.byUid[resolvedUid] = { status: 'working', waitingAsk: undefined }
  host.byUid[openUid] = { status: 'needs_you', waitingAsk: 'q-149' }

  let resolvedIds: ReadonlySet<string> | undefined
  function Harness({
    rows,
    visible
  }: {
    rows: readonly NativeChatMessage[]
    visible: readonly { id: string; uid: string; questionId: string }[]
  }) {
    resolvedIds = useResolvedAskMessageIds(true, BOT, rows)
    const openVisible = visible.filter((item) => !resolvedIds?.has(item.id))
    return (
      <NativeChatBotNeedsYouCards
        items={openVisible.map(({ uid, questionId }) => ({
          uid,
          questionId,
          question: `Question ${uid}?`
        }))}
        ownerBotId={BOT.id}
      />
    )
  }

  const visible = [
    { id: 'ask-148', uid: resolvedUid, questionId: 'q-148' },
    { id: 'ask-149', uid: openUid, questionId: 'q-149' }
  ]
  const { rerender } = render(<Harness rows={messages} visible={visible} />, {
    wrapper: TooltipProvider
  })
  await settle()

  // Only the 2 mounted asks were read — not all 150 asks in the transcript.
  expect(host.reads.map((read) => read.uid)).toEqual([resolvedUid, openUid])
  expect(resolvedIds?.has('ask-148')).toBe(true)
  expect(resolvedIds?.has('ask-149')).toBe(false)

  // Unnamed items notice re-reads only the still-open mounted ask, never the already-folded ask or unmounted asks.
  host.reads = []
  act(() => emitBotsChangedWindowEvent('local', { kinds: ['items'] }))
  await settle()
  expect(host.reads.map((read) => read.uid)).toEqual([openUid])

  // A new ask arriving triggers only one read for the new ask, without re-reading earlier asks.
  host.reads = []
  const freshUid = newItemUid()
  host.byUid[freshUid] = { status: 'needs_you', waitingAsk: 'q-150' }
  rerender(
    <Harness
      rows={[...messages, askMsg('ask-150', freshUid, 'q-150')]}
      visible={[...visible, { id: 'ask-150', uid: freshUid, questionId: 'q-150' }]}
    />
  )
  await settle()
  expect(host.reads.map((read) => read.uid)).toEqual([freshUid])
})

function makeAskMessage(id: string, uid: string, questionId?: string): NativeChatMessage {
  return {
    id,
    role: 'system',
    source: 'transcript',
    timestamp: 1,
    blocks: [],
    botItemNote: {
      noteId: id,
      by: 'bot',
      entries: [
        {
          uid,
          number: 1,
          title: `Item ${uid}`,
          status: 'working',
          event: 'commented',
          text: `Question ${id}?`,
          ...(questionId ? { question: { id: questionId, text: `Question ${id}?` } } : {})
        },
        {
          uid,
          number: 1,
          title: `Item ${uid}`,
          status: 'needs_you',
          event: 'status',
          from: 'working',
          to: 'needs_you'
        }
      ]
    }
  }
}

it('does not resolve a newer ask from an older cached read, keeps it open on failed refresh, and resolves once a newer read lands', async () => {
  const uid = newItemUid()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e10' }

    let resolvedIds: ReadonlySet<string> | undefined
    function Harness({
      rows,
      visible
    }: {
      rows: readonly NativeChatMessage[]
      visible: readonly { id: string; uid: string; questionId: string }[]
    }) {
      resolvedIds = useResolvedAskMessageIds(true, BOT, rows)
      const openVisible = visible.filter((item) => !resolvedIds?.has(item.id))
      return (
        <NativeChatBotNeedsYouCards
          items={openVisible.map(({ uid: itemUid, questionId }) => ({
            uid: itemUid,
            questionId,
            question: `Question ${questionId}?`
          }))}
          ownerBotId={BOT.id}
        />
      )
    }

    const firstMsg = makeAskMessage('ask-e4', uid, 'e4')
    const { queryByText, rerender } = render(
      <Harness rows={[firstMsg]} visible={[{ id: 'ask-e4', uid, questionId: 'e4' }]} />,
      { wrapper: TooltipProvider }
    )
    await settle()
    expect(resolvedIds?.has('ask-e4')).toBe(true)

    // Cache now holds e10 without waitingAsk; a newer ask e20 arrives while refresh fails.
    const secondMsg = makeAskMessage('ask-e20', uid, 'e20')
    host.byUid[uid] = { status: 'needs_you', waitingAsk: 'e20', lastEventId: 'e20', fail: true }
    rerender(
      <Harness
        rows={[firstMsg, secondMsg]}
        visible={[
          { id: 'ask-e4', uid, questionId: 'e4' },
          { id: 'ask-e20', uid, questionId: 'e20' }
        ]}
      />
    )
    await settle()
    expect(resolvedIds?.has('ask-e4')).toBe(true)
    expect(resolvedIds?.has('ask-e20')).toBe(false)
    expect(queryByText('Needs you')).not.toBeNull()

    // Once a read including e20 lands with an answer (e21), e20 resolves.
    host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e21' }
    itemsNotice([uid])
    await settle()
    expect(resolvedIds?.has('ask-e20')).toBe(true)

    // A read with a superseding ask (e25) also resolves an ask it covers (e22), while e25 stays open.
    const thirdMsg = makeAskMessage('ask-e22', uid, 'e22')
    const fourthMsg = makeAskMessage('ask-e25', uid, 'e25')
    host.byUid[uid] = { status: 'needs_you', waitingAsk: 'e25', lastEventId: 'e25' }
    rerender(
      <Harness
        rows={[firstMsg, secondMsg, thirdMsg, fourthMsg]}
        visible={[
          { id: 'ask-e4', uid, questionId: 'e4' },
          { id: 'ask-e20', uid, questionId: 'e20' },
          { id: 'ask-e22', uid, questionId: 'e22' },
          { id: 'ask-e25', uid, questionId: 'e25' }
        ]}
      />
    )
    await settle()
    expect(resolvedIds?.has('ask-e22')).toBe(true)
    expect(resolvedIds?.has('ask-e25')).toBe(false)
  } finally {
    warn.mockRestore()
  }
})

it('unfolds a folded legacy ask when its item returns to needs_you on a named notice, without reading untouched historical asks', async () => {
  const uid = newItemUid()
  const untouchedUid = newItemUid()
  host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e10' }
  host.byUid[untouchedUid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e10' }

  const rows = [makeAskMessage('legacy-old', untouchedUid), makeAskMessage('legacy-1', uid)]
  let resolvedIds: ReadonlySet<string> | undefined
  function Harness() {
    resolvedIds = useResolvedAskMessageIds(true, BOT, rows)
    const open = !resolvedIds?.has('legacy-1')
    return (
      <NativeChatBotNeedsYouCards
        items={open ? [{ uid, question: 'Question legacy-1?' }] : []}
        ownerBotId={BOT.id}
      />
    )
  }

  const { queryByText } = render(<Harness />, { wrapper: TooltipProvider })
  await settle()
  // Only the mounted legacy ask was read; once answered it folds and unmounts its card.
  expect(host.reads.map((read) => read.uid)).toEqual([uid])
  expect(resolvedIds?.has('legacy-1')).toBe(true)
  expect(queryByText('Needs you')).toBeNull()

  // Named notice while still resolved keeps it folded without reading untouched historical asks.
  host.reads = []
  host.byUid[uid] = { status: 'done', waitingAsk: undefined, lastEventId: 'e11' }
  itemsNotice([uid])
  await settle()
  expect(host.reads.map((read) => read.uid)).toEqual([uid])
  expect(resolvedIds?.has('legacy-1')).toBe(true)

  // Moving the folded legacy item back to needs_you returns it to standalone presentation.
  host.reads = []
  host.byUid[uid] = { status: 'needs_you', waitingAsk: undefined, lastEventId: 'e12' }
  itemsNotice([uid])
  await settle()
  expect(host.reads.map((read) => read.uid)).toEqual([uid])
  expect(resolvedIds?.has('legacy-1') ?? false).toBe(false)
  expect(queryByText('Needs you')).not.toBeNull()
})

it('re-folds an offscreen legacy ask when answered after an offscreen unfold on named notices without reading untouched asks', async () => {
  const uid = newItemUid()
  const untouchedUid = newItemUid()
  host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e10' }
  host.byUid[untouchedUid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e10' }

  const rows = [makeAskMessage('legacy-old', untouchedUid), makeAskMessage('legacy-1', uid)]
  let resolvedIds: ReadonlySet<string> | undefined
  function Harness({ inViewport }: { inViewport: boolean }) {
    resolvedIds = useResolvedAskMessageIds(true, BOT, rows)
    const open = inViewport && !resolvedIds?.has('legacy-1')
    return (
      <NativeChatBotNeedsYouCards
        items={open ? [{ uid, question: 'Question legacy-1?' }] : []}
        ownerBotId={BOT.id}
      />
    )
  }

  // First mount in viewport so legacy-1 reads and folds, then scroll it offscreen.
  const { rerender } = render(<Harness inViewport />, { wrapper: TooltipProvider })
  await settle()
  expect(resolvedIds?.has('legacy-1')).toBe(true)
  rerender(<Harness inViewport={false} />)

  // Notice 1 moves the offscreen legacy item back to needs_you (unfolds without mounting its card).
  host.reads = []
  host.byUid[uid] = { status: 'needs_you', waitingAsk: undefined, lastEventId: 'e11' }
  itemsNotice([uid])
  await settle()
  expect(host.reads.map((read) => read.uid)).toEqual([uid])
  expect(resolvedIds?.has('legacy-1') ?? false).toBe(false)

  // Notice 2 answers it while still offscreen: it must refresh and re-fold without touching historical asks.
  host.reads = []
  host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e12' }
  itemsNotice([uid])
  await settle()
  expect(host.reads.map((read) => read.uid)).toEqual([uid])
  expect(resolvedIds?.has('legacy-1')).toBe(true)
})

it('reads only shown legacy items on an unscoped notice, marks unshown ones stale until shown again, and still reads scoped notices', async () => {
  const uids = Array.from({ length: 20 }, () => newItemUid())
  const shownUids = uids.slice(0, 3)
  const unshownUids = uids.slice(3)
  const remountUid = unshownUids[0]!
  const scopedUid = unshownUids[1]!

  for (const uid of shownUids) {
    host.byUid[uid] = { status: 'needs_you', waitingAsk: undefined, lastEventId: 'e10' }
  }
  for (const uid of unshownUids) {
    host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e10' }
  }

  const rows = uids.map((uid, index) => makeAskMessage(`legacy-burst-${index}`, uid))
  let resolvedIds: ReadonlySet<string> | undefined
  function Harness({ visibleUids }: { visibleUids: readonly string[] }) {
    resolvedIds = useResolvedAskMessageIds(true, BOT, rows)
    return (
      <NativeChatBotNeedsYouCards
        items={visibleUids.map((uid) => ({ uid, question: `Question ${uid}?` }))}
        ownerBotId={BOT.id}
      />
    )
  }

  // All 20 legacy items are read this session, then only 3 stay shown while 17 remain watched but unshown.
  const { rerender } = render(<Harness visibleUids={uids} />, { wrapper: TooltipProvider })
  await settle()
  expect(host.reads).toHaveLength(20)
  rerender(<Harness visibleUids={shownUids} />)
  expect(resolvedIds?.has('legacy-burst-3')).toBe(true)
  expect(resolvedIds?.has('legacy-burst-4')).toBe(true)

  // Unscoped notice reads only the 3 currently shown items and marks the 17 unshown ones stale.
  host.reads = []
  host.byUid[remountUid] = { status: 'needs_you', waitingAsk: undefined, lastEventId: 'e11' }
  host.byUid[scopedUid] = { status: 'needs_you', waitingAsk: undefined, lastEventId: 'e11' }
  act(() => emitBotsChangedWindowEvent('local', { kinds: ['items'] }))
  await settle()
  expect(host.reads.map((read) => read.uid)).toEqual(shownUids)

  // Showing a stale unshown legacy item again reads it and picks up its updated status.
  host.reads = []
  rerender(<Harness visibleUids={[...shownUids, remountUid]} />)
  await settle()
  expect(host.reads).toEqual([{ uid: remountUid, page: { after: 'e10' } }])
  expect(resolvedIds?.has('legacy-burst-3') ?? false).toBe(false)

  // A scoped notice for another unshown legacy item still reads it immediately.
  host.reads = []
  itemsNotice([scopedUid])
  await settle()
  expect(host.reads).toEqual([{ uid: scopedUid, page: { after: 'e10' } }])
  expect(resolvedIds?.has('legacy-burst-4') ?? false).toBe(false)
})

it('botItemNowStatus only names a moved-on status from a fresh read', () => {
  expect(botItemNowStatus('waiting', { status: 'done' }, true)).toBe('done')
  expect(botItemNowStatus('waiting', { status: 'done' }, false)).toBeNull()
  expect(botItemNowStatus('waiting', { status: 'waiting' }, true)).toBeNull()
  expect(botItemNowStatus('waiting', null, true)).toBeNull()
  expect(botItemNowStatus('waiting', undefined, true)).toBeNull()
})

it('shows Now from a fresh read, hides it when a refresh fails, and updates it on the next successful notice', async () => {
  const uid = newItemUid()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    host.byUid[uid] = { status: 'done', waitingAsk: undefined, lastEventId: 'e10' }
    const { result } = renderHook(() => useBotItemNowStatus(BOT, uid, 'waiting'))
    await settle()
    expect(result.current).toBe('done')

    // The item reopened elsewhere, but the notice refresh fails: the retained Done read is
    // last-known only, so it must not keep being named current.
    host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e11', fail: true }
    itemsNotice([uid])
    await settle()
    expect(result.current).toBeNull()

    host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e12' }
    itemsNotice([uid])
    await settle()
    expect(result.current).toBe('working')
  } finally {
    warn.mockRestore()
  }
})

it('does not resurrect a stale Now on remount before revalidation lands', async () => {
  const uid = newItemUid()
  host.byUid[uid] = { status: 'done', waitingAsk: undefined, lastEventId: 'e10' }
  const first = renderHook(() => useBotItemNowStatus(BOT, uid, 'waiting'))
  await settle()
  expect(first.result.current).toBe('done')
  first.unmount()

  // Changed while unshown; the remount's re-read is held, so the retained Done read must
  // not be presented as current until that read lands.
  host.held = []
  host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e11' }
  const second = renderHook(() => useBotItemNowStatus(BOT, uid, 'waiting'))
  expect(second.result.current).toBeNull()
  await settle()
  expect(second.result.current).toBeNull()

  await landHeldRead()
  expect(second.result.current).toBe('working')
})

it('does not resurrect Now when a read started before hide lands after the hide, until remount revalidates', async () => {
  const uid = newItemUid()
  host.byUid[uid] = { status: 'done', waitingAsk: undefined, lastEventId: 'e10' }
  const first = renderHook(() => useBotItemNowStatus(BOT, uid, 'waiting'))
  await settle()
  expect(first.result.current).toBe('done')

  // A notice refresh starts and is held in flight; the last watcher hides before it lands.
  // Landing updates the retained last-known value, but must not make it fresh again.
  host.held = []
  host.byUid[uid] = { status: 'working', waitingAsk: undefined, lastEventId: 'e11' }
  itemsNotice([uid])
  first.unmount()
  await landHeldRead()

  // Remount after an unseen reopen: the retained value shows as Now only once the remount's
  // own held re-read lands, never from the pre-hide read.
  host.held = []
  host.byUid[uid] = { status: 'done', waitingAsk: undefined, lastEventId: 'e12' }
  // Capture every rendered value: the bug is the first render, before subscription effects
  // start revalidation and clear freshness again.
  const seen: (BotItemStatus | null)[] = []
  const second = renderHook(() => {
    const now = useBotItemNowStatus(BOT, uid, 'waiting')
    seen.push(now)
    return now
  })
  expect(seen).not.toContain('working')
  expect(second.result.current).toBeNull()
  await settle()
  expect(second.result.current).toBeNull()
  expect(seen).not.toContain('working')

  await landHeldRead()
  expect(second.result.current).toBe('done')
  expect(seen).not.toContain('working')
})
