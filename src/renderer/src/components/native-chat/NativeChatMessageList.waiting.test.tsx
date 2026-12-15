// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatMessageList } from './NativeChatMessageList'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatUserMessageRow } from './messages/rows/NativeChatUserMessageRow'
import type { NativeChatLiveSession } from './session/terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import type { NativeChatDeliveryNotice } from './messages/rows/NativeChatMessageRow'
import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import { structuredAgentSessionDeliveryNotices } from './session/structured/delivery/structured-agent-session-delivery-notices'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { NATIVE_CHAT_COMPACTING_ACTIVITY } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-status'

// The window is active: these checks cover Waiting, not the New divider's away state.
vi.mock('@/lib/window-activity/use-window-active', () => ({
  useWindowActive: (enabled: boolean) => enabled
}))

afterEach(cleanup)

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
  journalSubmissions?: readonly AgentJournalSubmission[],
  options?: {
    stopping?: boolean
    journalItems?: readonly AgentJournalRenderItem[]
  }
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
        journalItems={options?.journalItems}
        stopping={options?.stopping}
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
  expect(activity()).toBeNull()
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
  // Queued messages are cards outside the transcript; the running turn's bar owns generic working.
  const view = render(list('claude', working, true))
  expect(activity()).toBeNull()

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

it('does not restart Waiting when a later message failed or waits behind a running turn', () => {
  const working = [sent, row('reply', 'assistant', 'Looking.')]
  const view = render(list('claude', working, true))
  expect(activity()).toBeNull()

  const unsent: NativeChatMessage = { ...row('lost', 'user', 'Then the docs.'), unsent: true }
  view.rerender(list('claude', [...working, unsent], true))
  expect(activity()).toBeNull()

  const echo: NativeChatMessage = { ...row('pending:1', 'user', 'Then.'), pendingSend: 'queued' }
  view.rerender(list('codex', [...working, echo], true))
  expect(activity()).toBeNull()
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
  expect(activity()).toBeNull()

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
  // Still refused while another turn works: that turn does not restart Waiting.
  const earlier = [row('first', 'user', 'Hi.'), row('hi', 'assistant', 'Hi.')]
  view.rerender(list('claude', [...earlier, recorded], true, notices))
  expect(activity()).toBeNull()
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
  expect(activity()).toBeNull()
})

it('hides duplicate bare Working when a running turn bar exists, while keeping purposeful states and barless fallback', () => {
  const toolRow: NativeChatMessage = {
    id: 'tool-1',
    role: 'assistant',
    source: 'transcript',
    timestamp: (clock += 1),
    blocks: [
      {
        type: 'tool-call',
        name: 'Bash',
        input: { command: 'pnpm test' },
        callId: 'c1',
        state: 'running'
      }
    ]
  }
  const view = render(list('claude', [sent, toolRow], true))
  expect(activity()).toBeNull()

  // Explicit provider activity still renders even when its text matches the fallback wording.
  view.rerender(list('claude', [sent, toolRow], true, undefined, 'Running a command'))
  expect(activity()).toBe('Running a command')
  view.rerender(list('claude', [sent, toolRow], true, undefined, 'Working…'))
  expect(activity()).toBe('Working…')

  // Compaction still renders.
  view.rerender(list('claude', [sent, toolRow], true, undefined, NATIVE_CHAT_COMPACTING_ACTIVITY))
  expect(activity()).toBe('Compacting context…')

  // Stopping still renders.
  view.rerender(
    list('claude', [sent, toolRow], true, undefined, undefined, undefined, { stopping: true })
  )
  expect(activity()).toBe('Stopping…')

  // Live reasoning (Thinking) still renders.
  const thinkingItems: AgentJournalRenderItem[] = [
    {
      itemId: 'user-1',
      sequence: 1,
      revision: 1,
      observedAt: 1,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Fix the parser.' }] }
    },
    {
      itemId: 'turn-1',
      sequence: 2,
      revision: 1,
      observedAt: 2,
      body: {
        kind: 'status',
        text: '',
        turnLifecycle: { turnId: 't1', state: 'running', startedAt: 2 }
      }
    },
    {
      itemId: 'think-1',
      sequence: 3,
      revision: 1,
      observedAt: 3,
      body: { kind: 'message', role: 'reasoning', state: 'running', blocks: [] }
    }
  ]
  view.rerender(
    list('claude', [sent, toolRow], true, undefined, undefined, undefined, {
      journalItems: thinkingItems
    })
  )
  expect(activity()).toBe('Thinking')

  // A running turn with no top status bar keeps the bare Working fallback.
  view.rerender(list('claude', [], true))
  expect(activity()).toBe('Working…')
})
