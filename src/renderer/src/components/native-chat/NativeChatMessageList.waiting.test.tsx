// @vitest-environment happy-dom

import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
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
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { agentHostName } from '../../../../shared/agent-launch/catalog/agent-host-name'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useStructuredAgentSessionDeliveryNotices } from './session/structured/delivery/use-structured-agent-session-delivery-notices'
import {
  NativeChatHostSetupContext,
  type NativeChatHostSetup
} from './host-access/native-chat-host-setup'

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
  expect(activity()).toBe('Working…')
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
  expect(activity()).toBe('Working…')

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

it('keeps a running turn Working when a later message failed or waits behind it', () => {
  const working = [sent, row('reply', 'assistant', 'Looking.')]
  const view = render(list('claude', working, true))
  expect(activity()).toBe('Working…')

  const unsent: NativeChatMessage = { ...row('lost', 'user', 'Then the docs.'), unsent: true }
  view.rerender(list('claude', [...working, unsent], true))
  expect(activity()).toBe('Working…')

  const echo: NativeChatMessage = { ...row('pending:1', 'user', 'Then.'), pendingSend: 'queued' }
  view.rerender(list('codex', [...working, echo], true))
  expect(activity()).toBe('Working…')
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
  expect(activity()).toBe('Working…')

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
  expect(activity()).toBe('Working…')
  cleanup()
  render(userRow(notice!))
  expect(screen.getByText(notice!.text!)).toBeTruthy()
})

function rejectedWithFact(
  clientMessageId: string,
  reason: string,
  rejection: AgentSessionFailureFact
): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: 'f',
    dispatchState: 'rejected',
    providerItemId: null,
    reason,
    rejection,
    submittedAt: 1,
    resolvedAt: 2
  }
}

function userRowInSetup(
  recorded: NativeChatMessage,
  deliveryNotice: NativeChatDeliveryNotice,
  setup: NativeChatHostSetup
): React.JSX.Element {
  return (
    <TooltipProvider>
      <NativeChatHostSetupContext.Provider value={setup}>
        <NativeChatUserMessageRow
          message={recorded}
          markdown="Old message"
          prose={[]}
          rowRef={{ current: null }}
          onRefolded={() => {}}
          deliveryNotice={deliveryNotice}
        />
      </NativeChatHostSetupContext.Provider>
    </TooltipProvider>
  )
}

it('keeps the historical failed agent and drops current setup on a rejected notSignedIn delivery notice', () => {
  const reason = agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
    surface: 'rejection',
    agentName: 'Pi'
  }).reason
  const recorded = row(agentJournalSubmissionKey('c-pi'), 'user', 'Old message')
  const notices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [rejectedWithFact('c-pi', reason, agentSessionFailureFact('notSignedIn'))],
    agentName: 'OpenCode 2',
    hostAgentName: 'OpenCode 2',
    startFailures: []
  })
  const notice = notices.get(recorded.id)!
  expect(notice.text).toContain('Sign in to Pi')
  expect(notice.text).not.toContain('OpenCode 2')
  expect(notice.signIn).toMatchObject({ agentName: 'Pi' })
  const signIn = vi.fn()
  const setup: NativeChatHostSetup = {
    signIn: { signingIn: false, signIn, loginCommand: 'opencode2 auth login' },
    install: null,
    signInAccountLabel: 'Work codex',
    switchedToSignInAccount: true
  }
  render(userRowInSetup(recorded, notice, setup))
  expect(screen.getByText("Not sent: Pi isn't signed in.")).toBeTruthy()
  expect(screen.queryByText('Signed in. Send again.')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
  expect(screen.queryByText(/Work codex|Orca switched/)).toBeNull()
  expect(signIn).not.toHaveBeenCalled()
  cleanup()
  render(
    userRowInSetup(recorded, notice, {
      ...setup,
      signIn: { signingIn: false, signedIn: true, signIn }
    })
  )
  expect(screen.getByText("Not sent: Pi isn't signed in.")).toBeTruthy()
  expect(screen.queryByText('Signed in. Send again.')).toBeNull()
})

it('keeps foreign rejected notSignedIn wording without the current setup or login target', () => {
  const reason = 'Please authenticate from its own window.'
  const recorded = row(agentJournalSubmissionKey('c-foreign'), 'user', 'Old message')
  const notices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [rejectedWithFact('c-foreign', reason, agentSessionFailureFact('notSignedIn'))],
    agentName: 'OpenCode 2',
    hostAgentName: 'OpenCode 2',
    startFailures: []
  })
  const notice = notices.get(recorded.id)!
  expect(notice.text).toBe(reason)
  expect(notice.signIn).toBeUndefined()
  expect(notice.failureKind).toBeUndefined()
  const signIn = vi.fn()
  render(
    userRowInSetup(recorded, notice, {
      signIn: { signingIn: false, signedIn: true, signIn },
      install: null,
      signInAccountLabel: 'Work codex',
      switchedToSignInAccount: true
    })
  )
  expect(screen.getByText(reason)).toBeTruthy()
  expect(
    screen.queryByText(/OpenCode 2|Work codex|Orca switched|Signed in\. Send again\./)
  ).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
  expect(signIn).not.toHaveBeenCalled()
})

it('keeps a current zh-CN Qoder CLI China rejected notSignedIn notice on the localized sign-in path', async () => {
  await setRendererUiLanguage('zh')
  try {
    const localized = structuredAgentLabel('qoder-cn')
    const canonical = agentHostName('qoder-cn')
    expect(localized).toBe('Qoder CLI 中国版')
    expect(canonical).toBe('Qoder CLI China')
    const reason = agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), {
      surface: 'rejection',
      agentName: canonical
    }).reason
    const recorded = row(agentJournalSubmissionKey('c-qoder'), 'user', 'Old message')
    const submission = rejectedWithFact('c-qoder', reason, agentSessionFailureFact('notSignedIn'))
    const { result } = renderHook(() =>
      useStructuredAgentSessionDeliveryNotices({
        pending: [],
        submissions: [submission],
        journalItems: [],
        agentName: localized,
        hostAgentName: canonical,
        startFailures: []
      })
    )
    const notice = result.current.get(recorded.id)!
    expect(notice.failureKind).toBe('notSignedIn')
    expect(notice.signIn).toMatchObject({ agentName: localized })
    expect(notice.signIn?.historical).toBeUndefined()
    const signIn = vi.fn()
    const setup: NativeChatHostSetup = {
      signIn: { signingIn: false, signIn, loginCommand: 'qoderclicn' },
      install: null
    }
    render(userRowInSetup(recorded, notice, setup))
    expect(screen.getByText('Qoder CLI 中国版 尚未登录')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '登录' }))
    expect(signIn).toHaveBeenCalledTimes(1)
    cleanup()
    render(
      userRowInSetup(recorded, notice, {
        ...setup,
        signIn: { signingIn: false, signedIn: true, signIn, loginCommand: 'qoderclicn' }
      })
    )
    expect(screen.getByText('已登录，请重新发送')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '登录' })).toBeNull()
    cleanup()
    render(
      userRowInSetup(recorded, notice, {
        ...setup,
        signInAccountLabel: 'Work qoder',
        switchedToSignInAccount: false
      })
    )
    expect(screen.getByText('Qoder CLI 中国版 尚未使用“Work qoder”账户登录。')).toBeTruthy()
  } finally {
    await setRendererUiLanguage('en')
  }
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
  expect(activity()).toBe('Working…')
})

it('keeps Working beside the composer while a long tool call runs under the turn bar', () => {
  const bash: NativeChatMessage = {
    id: 'tool-1',
    role: 'assistant',
    source: 'transcript',
    timestamp: (clock += 1),
    blocks: [
      {
        type: 'tool-call',
        name: 'Bash',
        input: { command: 'sleep 240' },
        callId: 'c1',
        state: 'running'
      }
    ]
  }
  render(list('claude', [sent, bash], true))
  expect(activity()).toBe('Working…')
})
