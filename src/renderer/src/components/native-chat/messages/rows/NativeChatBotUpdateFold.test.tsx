// @vitest-environment happy-dom
import { useMemo, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import { FoldedIconStack, FoldedMailIconStack } from './NativeChatFoldedMailIcons'
import { nativeChatBotUpdateLine } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'
import { NativeChatBotUpdateFold } from './NativeChatBotUpdateFold'
import { useNativeChatCalmFoldHead } from './use-native-chat-calm-fold-head'
import { NativeChatDisclosureContext } from '../disclosure/native-chat-disclosure-store'

vi.mock('./NativeChatAgentMessageCard', async () => {
  const { useNativeChatDisclosure } = await import('../disclosure/native-chat-disclosure-store')
  const { agentMessageSenderKey } =
    await import('../../../../../../shared/agent-session/view/messages/agent-message-sender-bot')
  type MockSender = Parameters<typeof agentMessageSenderKey>[0]
  return {
    NativeChatAgentMessageMark: function MockMark({
      from,
      enlargeKey
    }: {
      from: { senders: readonly MockSender[] }
      enlargeKey?: string
    }) {
      const sender = from.senders[0]
      const name = sender?.name ?? ''
      const { open, setOpen } = useNativeChatDisclosure(
        enlargeKey
          ? `bot-avatar:${enlargeKey}:${agentMessageSenderKey(sender) || name}`
          : undefined,
        false
      )
      if (!enlargeKey) {
        return <span data-mark={name} />
      }
      return (
        <span>
          <button type="button" data-avatar={name} onClick={() => setOpen(true)}>
            {name}
          </button>
          {open ? <span data-open-avatar={name} /> : null}
        </span>
      )
    }
  }
})

afterEach(cleanup)
beforeEach(() => vi.useRealTimers())

const mail = (id: string, sender = 'Quill'): NativeChatMessage => ({
  id,
  role: 'user',
  source: 'transcript',
  timestamp: 1,
  blocks: [{ type: 'text', text: `Update ${id}` }],
  from: {
    kind: 'agent',
    senders: [
      {
        party: { address: `term_${id}`, terminalHandle: null, orcaSessionId: null },
        name: sender
      }
    ],
    orchestration: null
  }
})

const addressedMail = (id: string, name: string, address: string): NativeChatMessage => ({
  ...mail(id, name),
  from: {
    kind: 'agent',
    senders: [{ party: { address, terminalHandle: null, orcaSessionId: null }, name }],
    orchestration: null
  }
})

const runOf = (count: number) => Array.from({ length: count }, (_, index) => mail(`m${index}`))

let readerLeft = vi.fn()
const SCROLL = {
  canAdjustToolRunScroll: () => false,
  adjustToolRunScroll: () => {},
  readerLeavesEnd: () => readerLeft()
}

function renderFold(updates: readonly NativeChatMessage[], readerLeavesEnd = vi.fn()) {
  readerLeft = readerLeavesEnd
  const view = (next: readonly NativeChatMessage[]) => (
    <NativeChatTranscriptScrollContext.Provider value={SCROLL}>
      <NativeChatBotUpdateFold
        updates={next}
        renderUpdate={(message) => <span data-child={message.id}>{message.id}</span>}
      />
    </NativeChatTranscriptScrollContext.Provider>
  )
  const result = render(view(updates))
  return { ...result, update: (next: readonly NativeChatMessage[]) => result.rerender(view(next)) }
}

/** A shared disclosure store, as a transcript runs: an avatar dialog's open state outlives its
 *  host row, so clearing it on fold-open (and only then) is observable here, not with local state. */
function DisclosureStoreProvider({ children }: { children: ReactNode }) {
  const store = useMemo(() => {
    const values = new Map<string, boolean>()
    const listeners = new Set<() => void>()
    return {
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      read: (key: string) => values.get(key),
      write: (key: string, open: boolean) => {
        values.set(key, open)
        listeners.forEach((notify) => notify())
      },
      toolRunMeasurements: new Map()
    }
  }, [])
  return (
    <NativeChatDisclosureContext.Provider value={store}>
      {children}
    </NativeChatDisclosureContext.Provider>
  )
}

function renderFoldWithDisclosure(updates: readonly NativeChatMessage[]) {
  const view = (next: readonly NativeChatMessage[]) => (
    <DisclosureStoreProvider>
      <NativeChatTranscriptScrollContext.Provider value={SCROLL}>
        <NativeChatBotUpdateFold
          updates={next}
          renderUpdate={(message) => <span data-child={message.id}>{message.id}</span>}
        />
      </NativeChatTranscriptScrollContext.Provider>
    </DisclosureStoreProvider>
  )
  const result = render(view(updates))
  return { ...result, update: (next: readonly NativeChatMessage[]) => result.rerender(view(next)) }
}

it('draws one line: the count and the newest sender and line', () => {
  const { container } = renderFold([mail('m1'), mail('m2', 'Harbor')])
  expect(container.querySelector('[data-native-chat-bot-fold-count]')?.textContent).toBe(
    '2 updates'
  )
  expect(container.querySelector('[data-native-chat-bot-fold-line]')?.textContent).toBe(
    'Harbor: Update m2'
  )
  expect(container.querySelector('[data-native-chat-bot-fold-children]')).toBeNull()
})

it('opens in place on a rail, stops following the end, and stays open as updates arrive', () => {
  const leaves = vi.fn()
  const { container, getByRole, update } = renderFold(runOf(3), leaves)
  fireEvent.click(getByRole('button', { expanded: false }))
  expect(leaves).toHaveBeenCalledTimes(1)
  const children = () =>
    [...container.querySelectorAll('[data-child]')].map((node) => node.getAttribute('data-child'))
  expect(children()).toEqual(['m0', 'm1', 'm2'])
  update(runOf(5))
  expect(children()).toEqual(['m0', 'm1', 'm2', 'm3', 'm4'])
  fireEvent.click(getByRole('button', { expanded: true }))
  expect(children()).toEqual([])
})

it('changes at most once every 1.5s during a burst, landing on the newest', () => {
  vi.useFakeTimers()
  vi.setSystemTime(10_000)
  const newest = new Map<number, NativeChatMessage>()
  const at = (count: number) =>
    newest.get(count) ?? newest.set(count, mail(`m${count}`)).get(count)!
  const { result, rerender } = renderHook(
    ({ count }) => useNativeChatCalmFoldHead(count, at(count)),
    { initialProps: { count: 2 } }
  )
  // The first visible head owns a full calm window.
  rerender({ count: 3 })
  act(() => vi.advanceTimersByTime(0))
  expect(result.current.count).toBe(2)
  // Three more within the calm window wait, and only the newest lands.
  for (const count of [4, 5, 6]) {
    act(() => vi.advanceTimersByTime(200))
    rerender({ count })
    expect(result.current.count).toBe(2)
  }
  act(() => vi.advanceTimersByTime(900))
  expect(result.current.count).toBe(6)
  expect(result.current.newest.id).toBe('m6')
})

it('fades only, and not at all under reduced motion', () => {
  const { container } = renderFold(runOf(2))
  for (const part of ['count', 'line']) {
    const node = container.querySelector(`[data-native-chat-bot-fold-${part}]`)!
    expect(node.className).toContain('motion-reduce:animate-none')
    expect(node.className).not.toMatch(/slide-in|zoom-in|translate/)
  }
})

it('shows the latest same-ID edit at the existing calm deadline', () => {
  vi.useFakeTimers()
  const first = mail('first')
  const original = mail('edited')
  const { container, update } = renderFold([first, original])
  const preview = () => container.querySelector('[data-native-chat-bot-fold-line]')?.textContent
  update([first, { ...original, blocks: [{ type: 'text', text: 'First edit' }] }])
  act(() => vi.advanceTimersByTime(1000))
  update([first, { ...original, blocks: [{ type: 'text', text: 'Latest edit' }] }])
  act(() => vi.advanceTimersByTime(499))
  expect(preview()).toBe('Quill: Update edited')
  act(() => vi.advanceTimersByTime(1))
  expect(preview()).toBe('Quill: Latest edit')
})

it('translates request fold previews and derives distinct kind marks', () => {
  const sentRequest: NativeChatMessage = {
    id: 'req1',
    role: 'system',
    source: 'transcript',
    timestamp: 6,
    blocks: [
      {
        type: 'text',
        text: 'Handed to Search',
        presentation: 'bot-request',
        botRequest: {
          toBotId: 'b2',
          toBotName: 'Search',
          purpose: 'handoff',
          subject: 'Webhook retry: review fixes',
          messageId: 'msg-sent'
        }
      }
    ]
  }
  const sentSessionRequest: NativeChatMessage = {
    id: 'sreq1',
    role: 'system',
    source: 'transcript',
    timestamp: 7,
    blocks: [
      {
        type: 'text',
        text: 'Handed to Audit · Check logs',
        presentation: 'sent-session-request',
        sentSessionRequest: {
          purpose: 'handoff',
          recipient: 'Audit',
          subject: 'Check logs'
        }
      }
    ]
  }
  const germanT = (key: string, fallback: string) =>
    key === 'components.native-chat.botRequest.handedTo' ? 'Übergeben an' : fallback
  expect(nativeChatBotUpdateLine(sentRequest, germanT)).toEqual({
    sender: null,
    line: 'Übergeben an Search · Webhook retry: review fixes',
    mark: 'request'
  })
  expect(nativeChatBotUpdateLine(sentSessionRequest, germanT)).toEqual({
    sender: null,
    line: 'Übergeben an Audit · Check logs',
    mark: 'request'
  })
})

it('keeps fixed-px slots and bg-chat-pane on FoldedMailIconStack while scaling var(--spacing) callers', () => {
  const sender = (id: string) => ({
    party: { address: `term_${id}`, terminalHandle: null, orcaSessionId: null },
    name: id
  })
  const mailView = render(
    <FoldedMailIconStack
      senders={[sender('Quill'), sender('Harbor')]}
      overflow={0}
      worktreeId={null}
    />
  )
  const mailStack = mailView.getByTestId('folded-mail-icon-stack')
  expect(mailStack.style.width).toBe('31px')
  const [firstMailSlot, secondMailSlot] = [...mailStack.children]
  expect(firstMailSlot?.className).toContain('bg-chat-pane')
  expect(firstMailSlot instanceof HTMLElement ? firstMailSlot.style.maskImage : '').toBe(
    'radial-gradient(circle at 22px 9px, transparent 10.5px, #000 11px)'
  )
  expect(secondMailSlot instanceof HTMLElement ? secondMailSlot.style.maskImage : '').toBe('')
  mailView.unmount()

  const scaledView = render(
    <FoldedIconStack
      unit="var(--spacing)"
      testId="scaled-stack"
      items={[
        { key: 'a', icon: <span /> },
        { key: 'b', icon: <span /> }
      ]}
    />
  )
  const scaledStack = scaledView.getByTestId('scaled-stack')
  expect(scaledStack.style.width).toBe('calc(7.75 * var(--spacing))')
  const [firstScaledSlot] = [...scaledStack.children]
  expect(firstScaledSlot?.className).not.toContain('bg-chat-pane')
  expect(firstScaledSlot instanceof HTMLElement ? firstScaledSlot.style.maskImage : '').toContain(
    'var(--spacing)'
  )
  scaledView.unmount()
})

it('holds the icon stack steady during the calm window even if the displayed row id is replaced', () => {
  vi.useFakeTimers()
  const toolAdded: NativeChatMessage = {
    id: 't1',
    role: 'system',
    source: 'transcript',
    timestamp: 4,
    blocks: [],
    toolAdded: {
      botId: 'b1',
      tool: { name: 'metrics-probe', detail: 'Queue lag', remote: false },
      addedAt: 4
    }
  }
  const { container, update } = renderFold([mail('s1'), mail('start-row')])
  const stack = () => container.querySelector('[data-native-chat-bot-fold-toggle] + span > span')
  expect(stack()?.children.length).toBe(1)

  // Worker mail replaces the worker-start row and a new tool update arrives before the calm deadline.
  update([mail('s1'), mail('merged-mail'), toolAdded])
  act(() => vi.advanceTimersByTime(500))
  expect(container.querySelector('[data-native-chat-bot-fold-count]')?.textContent).toBe(
    '2 updates'
  )
  expect(stack()?.children.length).toBe(1)

  act(() => vi.advanceTimersByTime(1000))
  expect(container.querySelector('[data-native-chat-bot-fold-count]')?.textContent).toBe(
    '3 updates'
  )
  expect(container.querySelector('[data-native-chat-bot-fold-line]')?.textContent).toBe(
    'Tool added'
  )
  expect(stack()?.children.length).toBe(2)
})

it('formats botContext, tidyUp, and agent item status fold previews with matching marks and hover-revealed chevron', () => {
  const t = (_key: string, fallback: string, values?: Record<string, unknown>) =>
    values?.count !== undefined ? fallback.replace('{{count}}', String(values.count)) : fallback
  const contextMsg: NativeChatMessage = {
    id: 'ctx1',
    role: 'system',
    source: 'transcript',
    timestamp: 8,
    blocks: [
      {
        type: 'text',
        text: 'Updated soul applied · Memory edited outside this chat',
        presentation: 'bot-context',
        botContext: { botId: 'b1', changed: ['soul', 'memory'] }
      }
    ]
  }
  const tidyMsg: NativeChatMessage = {
    id: 'tidy1',
    role: 'system',
    source: 'transcript',
    timestamp: 9,
    blocks: [
      {
        type: 'text',
        text: 'Tidied memory · 3 changes',
        presentation: 'bot-tidy-up',
        tidyUp: { botId: 'b1', changes: 3 }
      }
    ]
  }
  const itemStatusMsg: NativeChatMessage = {
    id: 'status1',
    role: 'system',
    source: 'transcript',
    timestamp: 10,
    blocks: [],
    botItemNote: {
      noteId: 'w-1',
      by: 'bot',
      entries: [
        {
          uid: 'item-1',
          number: 1,
          title: 'Fix login redirect',
          status: 'working',
          event: 'status',
          from: 'planned',
          to: 'working'
        }
      ]
    }
  }
  expect(nativeChatBotUpdateLine(contextMsg, t)).toEqual({
    sender: null,
    line: 'Updated soul applied · Memory edited outside this chat',
    mark: 'context'
  })
  expect(nativeChatBotUpdateLine(tidyMsg, t)).toEqual({
    sender: null,
    line: 'Tidied memory · 3 changes',
    mark: 'memory'
  })
  expect(nativeChatBotUpdateLine(itemStatusMsg, t)).toEqual({
    sender: null,
    line: 'Fix login redirect · In progress',
    mark: 'item'
  })

  const { container } = renderFold([contextMsg, itemStatusMsg])
  const chevronSlot = container.querySelector('[data-timeline-right-slot="chevron"]')
  expect(chevronSlot?.getAttribute('data-reveal-on-hover')).toBe('true')
  expect(chevronSlot?.className).toContain('can-hover:opacity-0')
  expect(chevronSlot?.className).not.toContain('translate-x')
})

it('keeps an open avatar dialog when a newer sender replaces the fold mark', () => {
  vi.useFakeTimers()
  const senderMail = (id: string, name: string): NativeChatMessage => ({
    ...mail(id, name),
    from: {
      kind: 'agent',
      senders: [
        {
          party: {
            address: `term_${name}`,
            terminalHandle: null,
            orcaSessionId: null
          },
          name
        }
      ],
      orchestration: null
    }
  })
  const alice1 = senderMail('a1', 'Alice')
  const alice2 = senderMail('a2', 'Alice')
  const bob = senderMail('b1', 'Bob')
  const { container, update } = renderFold([alice1, alice2])
  // Alice's avatar dialog opens on the lone-row-turned-fold host.
  fireEvent.click(container.querySelector('[data-avatar="Alice"]')!)
  expect(container.querySelector('[data-open-avatar="Alice"]')).not.toBeNull()

  // Bob's update replaces Alice as the representative agent mark after the calm deadline.
  update([alice1, alice2, bob])
  act(() => vi.advanceTimersByTime(1500))
  expect(container.querySelector('[data-mark="Bob"]')).not.toBeNull()
  expect(container.querySelector('[data-open-avatar="Alice"]')).not.toBeNull()
})

it('clears a closed-fold avatar dialog when the fold opens, so closing the fold does not reopen it', () => {
  const alice1 = addressedMail('a1', 'Alice', 'term_alice')
  const alice2 = addressedMail('a2', 'Alice', 'term_alice')
  const { container, getByRole } = renderFoldWithDisclosure([alice1, alice2])
  fireEvent.click(container.querySelector('[data-avatar="Alice"]')!)
  expect(container.querySelector('[data-open-avatar="Alice"]')).not.toBeNull()

  // The fold opens under the dialog (a history jump paging in, or the toggle): its hosts go.
  fireEvent.click(getByRole('button', { expanded: false }))
  expect(container.querySelector('[data-child="a1"]')).not.toBeNull()
  expect(container.querySelector('[data-open-avatar="Alice"]')).toBeNull()

  fireEvent.click(getByRole('button', { expanded: true }))
  expect(container.querySelector('[data-open-avatar="Alice"]')).toBeNull()
})

it('keys same-name senders by address, so one open dialog does not open the second sender', () => {
  const ada1 = addressedMail('a1', 'Ada', 'term_ada1')
  const ada1again = addressedMail('a1b', 'Ada', 'term_ada1')
  const ada2 = addressedMail('a2', 'Ada', 'term_ada2')
  const { container, update } = renderFoldWithDisclosure([ada1, ada1again])
  fireEvent.click(container.querySelector('[data-avatar="Ada"]')!)
  expect(container.querySelectorAll('[data-open-avatar="Ada"]')).toHaveLength(1)

  // A second Ada at a different address joins the fold: her host must stay closed.
  update([ada1, ada1again, ada2])
  expect(container.querySelectorAll('[data-open-avatar="Ada"]')).toHaveLength(1)
})
