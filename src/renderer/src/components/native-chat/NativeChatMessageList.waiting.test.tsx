// @vitest-environment happy-dom

import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NativeChatMessageList } from './NativeChatMessageList'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatUserMessageRow } from './messages/rows/NativeChatUserMessageRow'
import type { NativeChatLiveSession } from './session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { NativeChatLiveLine } from '../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import type { NativeChatDeliveryNotice } from './messages/rows/NativeChatMessageRow'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import { structuredAgentSessionDeliveryNotices } from './session/structured/delivery/structured-agent-session-delivery-notices'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { useNativeChatShownLiveLine } from './conversation/slots/use-native-chat-shown-live-line'

// The window is active: these checks cover Waiting, not the New divider's away state.
vi.mock('@/lib/window-activity/use-window-active', () => ({
  useWindowActive: (enabled: boolean) => enabled
}))

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

let clock = 0
function row(id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage {
  clock += 1
  return { id, role, source: 'transcript', timestamp: clock, blocks: [{ type: 'text', text }] }
}

function list(
  agent: AgentType,
  messages: NativeChatMessage[],
  isWorking: boolean,
  deliveryNotices?: ReadonlyMap<string, NativeChatDeliveryNotice>,
  activityText?: string,
  journalSubmissions?: readonly AgentJournalSubmission[]
): React.JSX.Element {
  const session: NativeChatLiveSession = {
    messages,
    agent,
    sessionId: 's1',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied'
  }
  return (
    <TooltipProvider>
      <NativeChatMessageList
        session={session}
        isWorking={isWorking}
        expandSignal={false}
        deliveryNotices={deliveryNotices}
        journalSubmissions={journalSubmissions}
        turnActivity={activityText ? { kind: 'description', text: activityText } : null}
      />
    </TooltipProvider>
  )
}

const sent = row('ask', 'user', 'Fix the parser.')
const sending = new Map<string, NativeChatDeliveryNotice>([[sent.id, { sending: true }]])

function activity(): string | null {
  return document.querySelector('[data-native-chat-turn-activity]')?.textContent ?? null
}

const tick = () => act(() => void vi.advanceTimersByTime(1_500))
function expectThinkingOnceStill(): void {
  expect(activity()).toBeNull()
  tick()
  expect(activity()).toBe('Thinking')
}

it.each([
  ['claude', 'Claude'],
  ['codex', 'Codex']
] as const)('sends to %s, then waits on it until its first output', (agent, name) => {
  // The first frame after Send: the host has not heard of the turn yet.
  const view = render(list(agent, [sent], false, sending))
  expect(activity()).toBe(`Sending to ${name}…`)
  expect(screen.queryByText('Sending…')).toBeNull()

  view.rerender(list(agent, [sent], true))
  expect(activity()).toBe(`Waiting for ${name}…`)

  view.rerender(list(agent, [sent, row('reply', 'assistant', 'Looking.')], true))
  expectThinkingOnceStill()
})

function userRow(deliveryNotice: NativeChatDeliveryNotice): React.JSX.Element {
  return (
    <TooltipProvider>
      <NativeChatUserMessageRow
        message={sent}
        markdown="Fix the parser."
        prose={[]}
        rowRef={{ current: null }}
        onRefolded={() => {}}
        deliveryNotice={deliveryNotice}
      />
    </TooltipProvider>
  )
}

it('shows a failed send its error and no spinner, and a send in flight no Sending…', () => {
  render(list('claude', [sent], false, new Map([[sent.id, { text: "Couldn't send" }]])))
  expect(activity()).toBeNull()
  cleanup()

  render(userRow({ text: "Couldn't send" }))
  expect(screen.getByText("Couldn't send")).toBeTruthy()
  cleanup()

  render(userRow({ sending: true }))
  expect(screen.getByText('Fix the parser.')).toBeTruthy()
  expect(screen.queryByText('Sending…')).toBeNull()
})

it('waits on the agent for a queued message only once it is dispatched', () => {
  const working = [sent, row('reply', 'assistant', 'Looking.')]
  // Queued messages are cards outside the transcript; the running turn keeps its Working.
  const view = render(list('claude', working, true))
  expectThinkingOnceStill()

  const queued = row('next', 'user', 'Then the docs.')
  view.rerender(
    list('claude', [...working, queued], false, new Map([[queued.id, { sending: true }]]))
  )
  expect(activity()).toBe('Sending to Claude…')
})

it('keeps waiting through system notes, and yields to live activity', () => {
  const note = row('note', 'system', 'Retrying after a rate limit.')
  const view = render(list('claude', [sent, note], true))
  expect(activity()).toBe('Waiting for Claude…')

  view.rerender(list('claude', [sent], true, undefined, 'Reading parser.ts'))
  expect(activity()).toBe('Reading parser.ts')
})

it('keeps a running turn Thinking when a later message failed or waits behind it', () => {
  const working = [sent, row('reply', 'assistant', 'Looking.')]
  const view = render(list('claude', working, true))
  expectThinkingOnceStill()

  const unsent: NativeChatMessage = { ...row('lost', 'user', 'Then the docs.'), unsent: true }
  view.rerender(list('claude', [...working, unsent], true))
  expect(activity()).toBe('Thinking')

  const echo: NativeChatMessage = { ...row('pending:1', 'user', 'Then.'), pendingSend: 'queued' }
  view.rerender(list('claude', [...working, echo], true))
  expect(activity()).toBe('Thinking')
})

it('waits on the agent for an opening send the host holds until dispatch', () => {
  const held: NativeChatMessage = { ...row('opening', 'user', 'Fix the parser.'), queued: true }
  render(list('codex', [row('old', 'user', 'Hi.'), row('hi', 'assistant', 'Hi.'), held], true))
  expect(activity()).toBe('Waiting for Codex…')
})

it('never waits on a terminal echo whose write went unconfirmed', () => {
  const answered = [row('next', 'user', 'Next.'), row('reply2', 'assistant', 'On it.')]
  const lost: NativeChatMessage = {
    ...row('pending:1', 'user', 'First try.'),
    pendingSend: 'active'
  }
  const view = render(list('claude', [...answered, lost], true))
  expectThinkingOnceStill()

  // The same echo while its send is in flight is what the line waits on.
  view.rerender(list('claude', [...answered, lost], false, new Map([[lost.id, { sending: true }]])))
  expect(activity()).toBe('Sending to Claude…')
})

function submission(state: AgentJournalSubmission['dispatchState'], reason: string | null) {
  return {
    clientMessageId: 'c1',
    fence: 1,
    payloadFingerprint: 'f',
    dispatchState: state,
    providerItemId: null,
    reason,
    submittedAt: 1,
    resolvedAt: state === 'pending' ? null : 2
  } satisfies AgentJournalSubmission
}

it('keeps the line once the host has the write and before the agent takes it', () => {
  const recorded = row(agentJournalSubmissionKey('c1'), 'user', 'Fix the parser.')
  const notices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [submission('pending', null)],
    agentName: 'Claude',
    startFailures: []
  })
  // The host recorded the send and has not reported a run yet.
  render(list('claude', [recorded], false, notices))
  expect(activity()).toBe('Sending to Claude…')
})

it('drops Waiting and keeps the failure on the message when the send is refused', () => {
  const recorded = row(agentJournalSubmissionKey('c1'), 'user', 'Fix the parser.')
  const notices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [submission('rejected', 'The agent did not answer in time.')],
    agentName: 'Claude',
    startFailures: []
  })
  const notice = notices.get(recorded.id)
  expect(notice?.text).toBeTruthy()
  const view = render(list('claude', [recorded], false, notices))
  expect(activity()).toBeNull()
  // Still refused while another turn works: that turn keeps its own label.
  const earlier = [row('first', 'user', 'Hi.'), row('hi', 'assistant', 'Hi.')]
  view.rerender(list('claude', [...earlier, recorded], true, notices))
  expectThinkingOnceStill()
  cleanup()
  render(userRow(notice!))
  expect(screen.getByText(notice!.text!)).toBeTruthy()
})

it('names the target agent while sending and waiting during a cross-agent switch', () => {
  const switchRow = row(agentJournalSubmissionKey('c-switch'), 'user', 'Take over on Codex.')
  const pendingNotices = structuredAgentSessionDeliveryNotices({
    pending: [
      {
        clientMessageId: 'c-switch',
        sessionId: 's1',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Take over on Codex.' }]
        },
        previewUris: [],
        queuedAt: 1,
        targetSelection: { agent: 'codex' },
        phase: 'sending',
        issued: true
      }
    ],
    submissions: [],
    agentName: 'Claude',
    startFailures: []
  })
  const view = render(list('claude', [switchRow], false, pendingNotices))
  expect(activity()).toBe('Sending to Codex…')

  const pendingSubmission: AgentJournalSubmission = {
    ...submission('pending', null),
    clientMessageId: 'c-switch',
    targetSelection: { agent: 'codex' }
  }
  const hostPendingNotices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [pendingSubmission],
    agentName: 'Claude',
    startFailures: []
  })
  view.rerender(
    list('claude', [switchRow], false, hostPendingNotices, undefined, [pendingSubmission])
  )
  expect(activity()).toBe('Sending to Codex…')

  const acceptedSubmission: AgentJournalSubmission = {
    ...pendingSubmission,
    dispatchState: 'accepted',
    resolvedAt: 2
  }
  view.rerender(list('claude', [switchRow], true, new Map(), undefined, [acceptedSubmission]))
  expect(activity()).toBe('Waiting for Codex…')

  view.rerender(
    list(
      'claude',
      [switchRow, row('reply-codex', 'assistant', 'On it.')],
      true,
      new Map(),
      undefined,
      [acceptedSubmission]
    )
  )
  expectThinkingOnceStill()
})

function call(id: string, command: string, state?: 'running' | 'completed'): NativeChatMessage {
  const tc = { type: 'tool-call' as const, name: 'Bash', input: { command } }
  const head = state ? { ...tc, callId: id, state } : tc
  const res = { type: 'tool-result' as const, output: 'ok', callId: id }
  return { ...row(id, 'assistant', ''), blocks: state === 'completed' ? [head, res] : [head] }
}

it('keeps the generic line off while a terminal-backed run names its running command', () => {
  render(list('claude', [sent, call('run', 'npm test')], true))
  tick()
  expect(activity()).toBeNull()
})

it('says Thinking in a quiet run header (done mark before Thinking), yields to next call in place and drops on reply', () => {
  const proto = HTMLElement.prototype
  vi.spyOn(proto, 'offsetHeight', 'get').mockReturnValue(600)
  vi.spyOn(proto, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(proto, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600))
  const runHeaders = () =>
    [...document.querySelectorAll('[data-native-chat-tool-run-state]')].map((h) => h.textContent)
  const ran = [sent, call('c1', 'npm test', 'completed')]
  const view = render(list('claude', ran, true))
  expect(runHeaders()).toEqual(['npm test'])
  tick()
  expect([runHeaders(), activity()]).toEqual([['npm test · Thinking'], null])
  expect(screen.getByRole('button', { name: 'npm test' })).toBeTruthy()
  const hdr = document.querySelector('[data-native-chat-tool-run-state]')!
  const item = (e: Element) => (e.matches('svg') ? '✓' : (e.textContent ?? ''))
  const tags = [...hdr.querySelectorAll('span,svg.lucide-check')].map(item)
  const order = tags.filter((t) => /^(npm test|✓|Thinking)$/.test(t))
  expect(order).toEqual(['npm test', '✓', 'Thinking'])
  const rows = () => document.querySelectorAll('[data-native-chat-row-key]').length
  const before = rows()
  view.rerender(list('claude', [...ran, call('c2', 'npm run lint', 'running')], true))
  expect([rows(), activity()]).toEqual([before, null])
  expect(runHeaders()).toEqual([expect.stringMatching(/^Running(?!.*Thinking)/)])
  const doneBoth = [...ran, call('c2', 'npm run lint', 'completed')]
  view.rerender(list('claude', doneBoth, true))
  tick()
  expect(runHeaders()[0]).toContain('· Thinking')
  view.rerender(list('claude', [...doneBoth, row('done', 'assistant', 'Tests pass.')], true))
  expect(document.querySelector('[data-native-chat-message-id="done"]')).not.toBeNull()
  expect(runHeaders()[0]).not.toContain('Thinking')
  expect(activity()).toBeNull()
})

const L0: NativeChatLiveLine = {
  thinking: false,
  stopping: false,
  activityText: null,
  waitingFor: null,
  reasoning: null
}
type SArgs = [NativeChatLiveLine | null, NativeChatMessage[], ('step' | 'gap' | null)?, string?]
const renderShown = (...initialProps: SArgs) =>
  renderHook((a: SArgs) => useNativeChatShownLiveLine(a[0], a[2] ?? null, a[1], a[3] ?? 'a'), {
    initialProps
  })

it('holds shown live line across gap calls, reasoning and specific handoffs; drops on reply above queued send, chat switch or image tail', () => {
  const ran = call('c1', 'c1', 'completed')
  const r = (state: 'running' | 'completed') => ({ ...row('r1', 'reasoning', 'W.'), state })
  const gap = renderShown(L0, [sent, ran], 'gap')
  const cur = () => gap.result.current
  tick()
  expect(cur()).toEqual({ line: null, runThinking: true })
  const fast = [sent, ran, call('c2', 'c2', 'completed')]
  gap.rerender([L0, fast, 'gap'])
  expect(cur()).toEqual({ line: null, runThinking: true })
  gap.rerender([{ ...L0, thinking: true }, [...fast, r('running')], 'gap'])
  expect([cur().line?.thinking, cur().runThinking]).toEqual([true, false])
  gap.rerender([L0, [...fast, r('completed')]])
  expect(cur().line).not.toBeNull()
  gap.rerender([L0, [...fast, r('completed'), r('running')]])
  expect(cur().line).not.toBeNull()
  gap.unmount()
  for (const first of [{ ...L0, waitingFor: 'Claude' }, null]) {
    const view = renderShown(first, [sent])
    expect(view.result.current.line !== null).toBe(first !== null)
    view.rerender([{ ...L0, thinking: true }, [sent]])
    view.rerender([L0, [sent]])
    expect(view.result.current.line).not.toBeNull()
    view.unmount()
  }
  const reply = row('reply', 'assistant', 'Done.')
  const queued: NativeChatMessage = { ...sent, id: 'next', queued: true, pendingSend: 'queued' }
  const tail = renderShown(L0, [sent, ran])
  const on = () => tail.result.current.line !== null
  const step = (m: NativeChatMessage[], chat = 'a') => {
    tail.rerender([L0, m, null, chat])
    return on()
  }
  tick()
  expect([on(), step([sent, ran, queued]), step([row('ask2', 'user', 'Go.')], 'b')]).toEqual([
    true,
    true,
    false
  ])
  tick()
  expect([on(), step([sent, ran, reply, queued], 'b'), step([sent, ran], 'c')]).toEqual([
    true,
    false,
    false
  ])
  tick()
  const img = { type: 'image-ref' as const, url: 'x.png' }
  const pictured = { ...reply, blocks: [...reply.blocks, img] }
  expect([on(), step([sent, ran, pictured], 'c')]).toEqual([true, false])
})
