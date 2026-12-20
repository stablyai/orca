import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { useBotLinkItemTarget } from '@/lib/agent-session/open/bot-link-item-target'
import { focusTerminal } from '@/lib/agent-session/open/open-located-agent-message-sender'
import { openPluginChat } from './plugin-view-chat-open'

vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  openDesktopStructuredSession: vi.fn()
}))
vi.mock('@/lib/agent-session/open/open-located-agent-message-sender', () => ({
  focusTerminal: vi.fn(async () => true),
  showLookupFailure: vi.fn()
}))
vi.mock('@/components/bots/bot-session-open', () => ({ openReviewedBotChat: vi.fn() }))

const LOCAL = 'repo-1::/work/a'
const PAIRED = 'repo-2::/work/b'
const open = (workspaceId: string, messageId?: string) =>
  openPluginChat({ kind: 'open-chat', requestId: 'r', workspaceId, sessionId: 'root', messageId })
const hostAsked = () => vi.mocked(openDesktopStructuredSession).mock.lastCall?.[1]?.target

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: LOCAL, repoId: 'repo-1', path: '/work/a', hostId: 'local' })],
      'repo-2': [
        makeWorktree({ id: PAIRED, repoId: 'repo-2', path: '/work/b', hostId: 'runtime:env-1' })
      ]
    }
  })
  // After a /clear another session carries the conversation on.
  vi.mocked(openDesktopStructuredSession).mockResolvedValue({
    kind: 'opened',
    target: { sessionId: 'current', worktreeId: LOCAL },
    tab: { id: 'tab', sessionId: 'current' }
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  useBotLinkItemTarget.setState({ target: null, prompt: null })
})

it("opens a chat on its workspace's own host", async () => {
  expect(await open(PAIRED)).toEqual({ requestId: 'r', ok: true })
  expect(hostAsked()).toEqual({ kind: 'environment', environmentId: 'env-1' })
  await open(LOCAL)
  expect(hostAsked()).toEqual({ kind: 'local' })
})

it('reports what the opened chat says about the message', async () => {
  const reply = open(LOCAL, 'm-1')
  await vi.waitFor(() => expect(useBotLinkItemTarget.getState().target).not.toBeNull())
  const { target } = useBotLinkItemTarget.getState()
  expect(target).toMatchObject({ sessionId: 'current', itemId: 'm-1' })
  target!.settled!('not_found')
  expect(await reply).toEqual({ requestId: 'r', ok: true, message: 'not_found' })
})

it('never reports a message as shown or gone while the chat has not said', async () => {
  vi.useFakeTimers()
  const reply = open(LOCAL, 'm-1')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await reply).toEqual({ requestId: 'r', ok: true, message: 'unknown' })
})

it("shows a terminal agent's terminal, which has no message to jump to", async () => {
  vi.mocked(openDesktopStructuredSession).mockResolvedValue({ kind: 'terminal', handle: 'term_1' })
  expect(await open(PAIRED, 'm-1')).toEqual({ requestId: 'r', ok: true, message: 'not_found' })
  expect(vi.mocked(focusTerminal).mock.lastCall?.slice(0, 2)).toEqual(['term_1', 'env-1'])

  vi.mocked(focusTerminal).mockResolvedValueOnce(false)
  expect(await open(PAIRED, 'm-1')).toMatchObject({ ok: false })
})

it('fails a chat that did not open, and jumps nowhere', async () => {
  vi.mocked(openDesktopStructuredSession).mockResolvedValueOnce({ kind: 'superseded' })
  expect(await open(LOCAL, 'm-1')).toMatchObject({ ok: false })
  expect(await open('repo-9::/gone', 'm-1')).toMatchObject({ ok: false })
  expect(useBotLinkItemTarget.getState().target).toBeNull()
})
