import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { webhookRuleId } from '../../../../../../src/shared/connector-webhook-contract'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatSavedAutomationDrawsWebhookCard } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { foldAutomationRunCards } from '../../../../../../src/shared/native-chat/transcript/native-chat-transcript-projection'
import { MobileNativeChatInBotChatContext } from '../../mobile-native-chat-bot-identity'
import { useMobileNativeChatTurnDisclosure } from '../turn-state/use-mobile-native-chat-turn-disclosure'
import { MOBILE_NATIVE_CHAT_GAP } from './mobile-native-chat-row-gaps'
import { useMobileBotUpdateList } from './use-mobile-bot-update-list'
import { useMobileNativeChatProjection } from './use-mobile-native-chat-projection'

vi.mock('react-native', () => ({ View: 'View' }))
// The list's own times are under test, not what its rows look like.
vi.mock('../bot-cards/mobile-bot-request-folded-mail', () => ({
  useMobileFoldedRequestMail: () => undefined
}))
vi.mock('../messages/MobileBotUpdateGroupRow', () => ({ MobileBotUpdateGroupRow: () => null }))
vi.mock('../messages/MobileNativeChatTimeStamp', async () => {
  const { createContext } = await import('react')
  return {
    MobileNativeChatStampContext: createContext(null),
    MobileNativeChatTimeStamp: () => null
  }
})

const SECOND = 1_000
const MINUTE = 60 * SECOND

const ask: NativeChatMessage = {
  id: 'ask',
  role: 'user',
  source: 'transcript',
  timestamp: 0,
  blocks: [{ type: 'text', text: 'Run this when the service calls.' }]
}
const tool: NativeChatMessage = {
  id: 'tool',
  role: 'assistant',
  source: 'transcript',
  timestamp: 2 * SECOND,
  blocks: [
    {
      type: 'tool-call',
      name: 'Bash',
      input: { command: 'orca' },
      callId: 'c1',
      state: 'completed'
    }
  ]
}
const card: NativeChatMessage = {
  id: 'card',
  role: 'system',
  source: 'transcript',
  timestamp: 4 * SECOND,
  blocks: [],
  automationSaved: {
    change: 'created',
    automation: {
      id: 'hooked',
      name: 'Failed payment follow-up',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: '',
      on: [{ id: webhookRuleId('wh_CreatedCreatedCr'), source: 'webhook', event: 'call' }],
      workspaceId: null
    }
  }
}
const answer: NativeChatMessage = {
  id: 'answer',
  role: 'assistant',
  source: 'transcript',
  timestamp: 6 * SECOND,
  blocks: [{ type: 'text', text: 'Saved. Copy the link from the card.' }]
}
/** Another update Orca wrote on its own, outside any turn: a saved automation with no webhook. */
const update = (id: string, timestamp: number): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp,
  blocks: [],
  automationSaved: {
    change: 'updated',
    automation: { ...card.automationSaved!.automation, id, on: [] }
  }
})

const inTurn = { kind: 'turn', turnItemId: 'turn-1' } as const

function journalOf(rows: NativeChatMessage[]) {
  const item = (
    itemId: string,
    body: AgentJournalRenderItem['body'],
    turnScope: AgentJournalRenderItem['turnScope']
  ): AgentJournalRenderItem => ({
    itemId,
    body,
    turnScope,
    revision: 1,
    sequence: 1,
    observedAt: 0
  })
  const turn = item(
    'turn-1',
    { kind: 'turn', turnId: 'turn-1', state: 'completed', userItemId: ask.id, startedAt: 0 },
    inTurn
  )
  const items = rows.map((row) =>
    row.role === 'user' || row.role === 'assistant'
      ? item(row.id, { kind: 'message', role: row.role, blocks: [] }, inTurn)
      : item(row.id, { kind: 'status', text: row.id }, { kind: 'thread' })
  )
  return { items: [items[0]!, turn, ...items.slice(1)], submissions: [], working: false }
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

/** Each drawn row's break above it, and the times the list puts over rows. */
function draw(messages: NativeChatMessage[]) {
  let gaps: Record<string, number> = {}
  const times: [string, number, number][] = []
  const drawn: string[] = []
  const turnJournal = journalOf(messages)
  const settledTurns = new Map([[ask.id, { startedAt: 0, workedSeconds: 6 }]])
  function Probe(): null {
    const disclosure = useMobileNativeChatTurnDisclosure({
      messages,
      turnJournal,
      enabled: true,
      isWorking: false,
      workingStartedAt: null,
      settledTurns,
      scopeKey: 'webhook-card'
    })
    const { list } = useMobileBotUpdateList(disclosure, () => createElement('Row'), {
      keyOf: (row) => row.id,
      workerReceipts: null,
      workerDock: [],
      fontScale: 1
    })
    gaps = {}
    times.length = 0
    drawn.length = 0
    list.rows.forEach((row, index) => {
      drawn.push(row.id)
      gaps[row.id] = list.resolveRow(index, row).rowGap ?? 0
      const element = list.renderItem({ item: row, index }) as React.ReactElement<{
        value?: { from: number; to: number }
      }>
      if (element.props.value) {
        times.push([row.id, element.props.value.from, element.props.value.to])
      }
    })
    return null
  }
  act(() => {
    tree = create(
      createElement(
        MobileNativeChatInBotChatContext.Provider,
        { value: true },
        createElement(Probe)
      )
    )
  })
  return { gaps, times, drawn }
}

it('keeps a break and a time over a webhook card saved while the agent was working', () => {
  const { gaps, times, drawn } = draw([ask, tool, card, answer])
  expect(drawn).toContain(card.id)
  expect(gaps[card.id]).toBe(MOBILE_NATIVE_CHAT_GAP.newTurn)
  expect(times).toEqual([[card.id, card.timestamp, card.timestamp]])
})

it('keeps one break and one time when an update follows the card', () => {
  const late = update('late', 10 * MINUTE)
  const { gaps, times, drawn } = draw([ask, tool, answer, card, late])
  expect(drawn).toContain(card.id)
  expect(gaps[card.id]).toBe(MOBILE_NATIVE_CHAT_GAP.newTurn)
  expect(gaps[late.id]).not.toBe(MOBILE_NATIVE_CHAT_GAP.newTurn)
  expect(times).toEqual([[card.id, card.timestamp, late.timestamp]])
})

it('keeps the break and time on the update that arrived before the card', () => {
  const early = update('early', 3 * SECOND)
  const { gaps, times, drawn } = draw([ask, tool, early, card])
  expect(drawn).toContain(card.id)
  expect(gaps[early.id]).toBe(MOBILE_NATIVE_CHAT_GAP.newTurn)
  expect(gaps[card.id]).not.toBe(MOBILE_NATIVE_CHAT_GAP.newTurn)
  expect(times).toEqual([[early.id, early.timestamp, card.timestamp]])
})

it('keeps one break and one time for a card between updates', () => {
  const early = update('early', 3 * SECOND)
  const late = update('late', 10 * MINUTE)
  const { gaps, times, drawn } = draw([ask, tool, early, card, late, answer])
  expect(drawn).toContain(card.id)
  expect(gaps[early.id]).toBe(MOBILE_NATIVE_CHAT_GAP.newTurn)
  expect(gaps[card.id]).not.toBe(MOBILE_NATIVE_CHAT_GAP.newTurn)
  expect(gaps[late.id]).not.toBe(MOBILE_NATIVE_CHAT_GAP.newTurn)
  expect(times).toEqual([[early.id, early.timestamp, late.timestamp]])
})

it('leaves one card of a webhook edited twice, and times the replaced rows as updates', () => {
  const again = (id: string, timestamp: number): NativeChatMessage => ({ ...card, id, timestamp })
  const rows = foldAutomationRunCards([
    ask,
    tool,
    card,
    again('edit1', 5 * SECOND),
    again('edit2', 5 * SECOND + 1),
    answer
  ])
  const { gaps, times, drawn } = draw(rows)
  expect(drawn).toContain('edit2')
  // The phone groups only more than three saved rows, so the two replaced ones keep a line each with no break.
  expect(gaps[card.id]).toBe(MOBILE_NATIVE_CHAT_GAP.newTurn)
  expect(gaps.edit1).toBe(0)
  expect(gaps.edit2).not.toBe(MOBILE_NATIVE_CHAT_GAP.newTurn)
  expect(times).toEqual([[card.id, card.timestamp, 5 * SECOND + 1]])
})

it('closes the earlier card when a newer one for its hook arrives live', () => {
  let cards: string[] = []
  const scope = ['webhook-card']
  function Probe({ messages }: { messages: NativeChatMessage[] }): null {
    cards = useMobileNativeChatProjection(messages, 'claude', scope, true)
      .filter((row) => nativeChatSavedAutomationDrawsWebhookCard(row.automationSaved))
      .map((row) => row.id)
    return null
  }
  const first = [ask, tool, card]
  act(() => {
    tree = create(createElement(Probe, { messages: first }))
  })
  expect(cards).toEqual([card.id])
  act(() => tree!.update(createElement(Probe, { messages: [...first, { ...card, id: 'edit' }] })))
  expect(cards).toEqual(['edit'])
})
