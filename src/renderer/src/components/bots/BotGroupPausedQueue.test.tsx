// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AgentSessionQueuedMessage } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../native-chat/pane/ownership/native-chat-view-memory'
import { useStructuredAgentSessionQueuedMessages } from '../native-chat/queue/use-structured-agent-session-queued-messages'
import { BotGroupPausedQueue } from './BotGroupPausedQueue'
import type { BotGroupSession } from './BotGroupSessionReader'

type Args = Parameters<typeof useStructuredAgentSessionQueuedMessages>[0]
type Write = Args['editTransport']['write']

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Resume reads its answer as this shape.
const resumed = { resumed: true } as never
const ROOM_TAB = { tabId: 'room-tab', worktreeId: 'wt-1', conversation: 'room:group-1' }
const bots = [
  makeTestBot({ id: 'scout', name: 'Scout' }),
  makeTestBot({ id: 'sage', name: 'Sage' })
]
const members = bots.map(({ id }) => ({ botId: id, sessionId: `session-${id}` }))
const held: AgentSessionQueuedMessage[] = [
  {
    messageId: 'held',
    position: 0,
    state: 'waiting',
    queuePaused: true,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'For six, please.' }] }
  }
]

function useMemberQueue(sessionId: string, answer: (sessionId: string) => ReturnType<Write>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Resume is the only write here, and each answer is one of its outcomes.
  const write = (() => answer(sessionId)) as Write
  const mutate: Args['mutate'] = async () => null
  return useStructuredAgentSessionQueuedMessages({
    enabled: true,
    queuedMessages: held,
    queuePause: { reason: 'restarted' },
    submissions: [],
    hasPendingPrompt: false,
    isWorking: false,
    steerInterrupts: false,
    stopping: false,
    transcriptShown: true,
    composerScopeKey: undefined,
    editTransport: { target: { kind: 'local' }, sessionId, capable: false, write },
    admit: () => ({ target: { kind: 'local' }, write, mutate }),
    capturePresentation: () => () => true,
    mutate
  })
}

function Room({ answer }: { answer: (sessionId: string) => ReturnType<Write> }) {
  const scout = useMemberQueue('session-scout', answer)
  const sage = useMemberQueue('session-sage', answer)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the line reads only each session's queue.
  const sessions = new Map([
    ['session-scout', { queuedMessages: scout }],
    ['session-sage', { queuedMessages: sage }]
  ]) as unknown as ReadonlyMap<string, BotGroupSession>
  return <BotGroupPausedQueue members={members} bots={bots} sessions={sessions} />
}

beforeEach(() => {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view memory reads only a tab's id.
    unifiedTabsByWorktree: { [ROOM_TAB.worktreeId]: [{ id: ROOM_TAB.tabId } as Tab] }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  releaseNativeChatViewTabs([ROOM_TAB.tabId])
})

it('one press resumes every paused member of a room tab once, and names the one that refuses', async () => {
  const report = vi.spyOn(toast, 'error').mockReturnValue('toast')
  const answered = Promise.withResolvers<void>()
  const sent: string[] = []
  render(
    <NativeChatViewTabContext value={ROOM_TAB}>
      <Room
        answer={async (sessionId) => {
          sent.push(sessionId)
          await answered.promise
          return sessionId === 'session-scout'
            ? {
                kind: 'not-done',
                notice: "The command didn't run.",
                failure: { kind: 'unconfirmed' }
              }
            : { kind: 'done', value: resumed }
        }}
      />
    </NativeChatViewTabContext>
  )
  const resume = screen.getByRole('button', { name: 'Resume' })
  await act(async () => {
    resume.click()
    resume.click()
  })
  expect(sent).toEqual(['session-scout', 'session-sage'])
  fireEvent.click(resume)
  await act(async () => answered.resolve())
  expect(sent).toHaveLength(2)
  expect(report.mock.calls).toEqual([['Scout', { description: "The command didn't run." }]])
})
