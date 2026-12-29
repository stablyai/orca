import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { openReviewedBotChat } from '@/components/bots/chats/bot-session-open'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { resolveWorkspaceAction } from '@/components/bots/work/workspace-agent-target'
import {
  activateAiVaultStructuredSession,
  openDesktopStructuredSession
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { readBotsEnabled } from '@/lib/bot-catalog'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { tellBotLinkItem } from '@/lib/agent-session/open/bot-link-item-outcome'
import { useBotLinkItemTarget } from '@/lib/agent-session/open/bot-link-item-target'
import { focusTerminal } from '@/lib/agent-session/open/open-located-agent-message-sender'
import {
  PLUGIN_CHAT_REFUSED_CODE,
  PLUGIN_CHAT_RETRY_CODE,
  PLUGIN_OPEN_CHAT_TIMEOUT_MS
} from '#shared/plugins/view/plugin-view-protocol'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { openPluginChat } from './plugin-view-chat-open'

vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: vi.fn(),
  openDesktopStructuredSession: vi.fn()
}))
vi.mock('@/lib/agent-session/open/open-located-agent-message-sender', () => ({
  focusTerminal: vi.fn(async () => true),
  showLookupFailure: vi.fn()
}))
vi.mock('@/components/bots/chats/bot-session-open', () => ({ openReviewedBotChat: vi.fn() }))
vi.mock('@/lib/bots/workspaces/bot-workspace', () => ({ findBotByWorkspace: vi.fn() }))
vi.mock('@/components/bots/work/workspace-agent-target', () => ({
  resolveWorkspaceAction: vi.fn()
}))
vi.mock('@/lib/bot-catalog', () => ({ readBots: () => [], readBotsEnabled: vi.fn(() => false) }))
vi.mock('@/lib/workspace/ownership/route-bot-open', () => ({ routeBotOpen: vi.fn(() => false) }))

const LOCAL = 'repo-1::/work/a'
const PAIRED = 'repo-2::/work/b'
const open = (workspaceId: string, messageId?: string) =>
  openChat({ workspaceId, sessionId: 'root', messageId })
const openChat = (chat: { workspaceId: string; sessionId: string; messageId?: string }) =>
  openPluginChat({ kind: 'open-chat', requestId: 'r', wslHosts: [], ...chat })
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
  tellBotLinkItem(target!, 'not_found')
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

it('tells a chat that is gone from one whose computer is off', async () => {
  const failing = async (reason: 'gone' | 'unknown' | 'unreachable' | 'unsupported') => {
    vi.mocked(openDesktopStructuredSession).mockResolvedValueOnce({
      kind: 'failed',
      failure: { reason, beforeEffects: true }
    })
    const reply = await open(PAIRED, 'm-1')
    return reply.ok ? null : reply.code
  }
  expect(await failing('gone')).toBe('chat_gone')
  expect(await failing('unknown')).toBe('chat_gone')
  expect(await failing('unreachable')).toBe(PLUGIN_CHAT_RETRY_CODE)
  expect(await failing('unsupported')).toBe(PLUGIN_CHAT_REFUSED_CODE)

  expect(await open('repo-9::/gone')).toMatchObject({ code: 'workspace_not_found' })
  useAppStore.setState({ runtimeEnvironments: [runtimeEnvironment('env-1', 'r1', 1)] })
  expect(await open('repo-9::/gone')).toMatchObject({ code: PLUGIN_CHAT_RETRY_CODE })
})

it("keeps the message for the desktop's Retry of a failed open", async () => {
  vi.mocked(openDesktopStructuredSession).mockResolvedValueOnce({ kind: 'superseded' })
  expect(await open(LOCAL, 'm-1')).toMatchObject({ ok: false })
  const { retry } = vi.mocked(openDesktopStructuredSession).mock.lastCall![1]!
  if (typeof retry !== 'function') {
    throw new Error('Retry opens the chat alone')
  }
  void retry()
  await vi.waitFor(() =>
    expect(useBotLinkItemTarget.getState().target).toMatchObject({ itemId: 'm-1' })
  )
})

it('answers while main still waits, however long the open took', async () => {
  vi.useFakeTimers()
  const opening = Promise.withResolvers<Awaited<ReturnType<typeof openDesktopStructuredSession>>>()
  vi.mocked(openDesktopStructuredSession).mockReturnValueOnce(opening.promise)
  const answered = vi.fn()
  void open(LOCAL, 'm-1').then(answered)
  await vi.advanceTimersByTimeAsync(40_000)
  opening.resolve({
    kind: 'opened',
    target: { sessionId: 'current', worktreeId: LOCAL },
    tab: { id: 'tab', sessionId: 'current' }
  })
  await vi.advanceTimersByTimeAsync(PLUGIN_OPEN_CHAT_TIMEOUT_MS - 40_000 - 1)
  expect(answered).toHaveBeenCalledWith({ requestId: 'r', ok: true, message: 'unknown' })
})

describe("an agent's chat", () => {
  const bot = makeTestBot({ id: 'bot-1' })
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const inWorkspace = (view: Partial<ReturnType<typeof resolveWorkspaceAction>>) =>
    vi.mocked(resolveWorkspaceAction).mockReturnValue({
      agent: bot,
      workspaceId: home,
      homeSessionId: null,
      person: 'owner',
      isOwnWorkspace: true,
      catalogHostId: 'local',
      target: { kind: 'local' },
      activationTarget: undefined,
      ...view
    })
  beforeEach(() => {
    vi.mocked(readBotsEnabled).mockReturnValue(true)
    vi.mocked(findBotByWorkspace).mockReturnValue(bot)
    inWorkspace({ isOwnWorkspace: true })
  })
  afterEach(() => void vi.mocked(readBotsEnabled).mockReturnValue(false))

  it("stays in a viewed teammate's workspace, and opens nothing without its target", async () => {
    const target = { kind: 'environment', environmentId: 'view' } as const
    inWorkspace({
      isOwnWorkspace: false,
      workspaceId: 'person:1',
      target,
      activationTarget: target
    })
    vi.mocked(activateAiVaultStructuredSession).mockResolvedValue(true)
    expect(await open(home)).toEqual({ requestId: 'r', ok: true })
    expect(vi.mocked(activateAiVaultStructuredSession).mock.lastCall).toEqual([
      { structuredSession: { sessionId: 'root', workspaceId: 'person:1' } },
      expect.anything(),
      target
    ])

    inWorkspace({ isOwnWorkspace: false, workspaceId: 'person:1', target: null })
    expect(await open(home)).toMatchObject({ ok: false })
    expect(openReviewedBotChat).not.toHaveBeenCalled()
  })

  it('takes the message along on Retry, and leaves a newer jump alone when it fails', async () => {
    const newer = { sessionId: 'other', itemId: 'm-2', settled: vi.fn() }
    useBotLinkItemTarget.setState({ target: newer })
    vi.mocked(openReviewedBotChat).mockResolvedValueOnce(false)
    expect(await open(home, 'm-1')).toMatchObject({ ok: false })
    expect(useBotLinkItemTarget.getState().target).toBe(newer)

    vi.mocked(openReviewedBotChat).mockResolvedValueOnce(true)
    const retry = vi.mocked(openReviewedBotChat).mock.lastCall![3]
    void retry!()
    await vi.waitFor(() =>
      expect(useBotLinkItemTarget.getState().target).toMatchObject({
        sessionId: 'root',
        itemId: 'm-1'
      })
    )
  })

  it("asks a group member's chat for its message, although its room opens instead", async () => {
    const sessionId = 'bot-group-member-1'
    vi.mocked(openReviewedBotChat).mockResolvedValueOnce(true)
    const reply = openChat({ workspaceId: home, sessionId, messageId: 'm-1' })
    await vi.waitFor(() => expect(useBotLinkItemTarget.getState().target).not.toBeNull())
    const { target } = useBotLinkItemTarget.getState()
    expect(target).toMatchObject({ sessionId, itemId: 'm-1' })
    tellBotLinkItem(target!, 'shown')
    expect(await reply).toEqual({ requestId: 'r', ok: true, message: 'shown' })
  })

  it('leaves no jump behind for a room that another window shows', async () => {
    const sessionId = 'bot-group-member-1'
    publishBotGroups([
      {
        id: 'group-1',
        hostId: 'local',
        name: 'Room',
        folderWorkspaceId: 'group-home',
        revision: 1,
        createdAt: 1,
        folder: '/room',
        replyMode: { kind: 'all' },
        members: [{ botId: bot.id, sessionId }]
      }
    ])
    vi.mocked(openReviewedBotChat).mockResolvedValueOnce(true)
    const reply = await openChat({ workspaceId: home, sessionId, messageId: 'm-1' })
    publishBotGroups([])
    expect(reply).toEqual({ requestId: 'r', ok: true, message: 'unknown' })
    expect(useBotLinkItemTarget.getState().target).toBeNull()
  })

  it('follows the chat that opened, and says why one did not', async () => {
    vi.mocked(openReviewedBotChat).mockImplementationOnce(async (...args) => {
      args[4]?.shown('after-clear')
      return true
    })
    void open(home, 'm-1')
    await vi.waitFor(() =>
      expect(useBotLinkItemTarget.getState().target).toMatchObject({ sessionId: 'after-clear' })
    )
    vi.mocked(openReviewedBotChat).mockImplementationOnce(async (...args) => {
      args[4]?.failed('gone')
      return false
    })
    expect(await open(home)).toMatchObject({ code: 'chat_gone' })
    vi.mocked(openReviewedBotChat).mockResolvedValueOnce(false)
    expect(await open(home)).toMatchObject({ code: PLUGIN_CHAT_RETRY_CODE })
  })

  it('sends the message along to the window that holds the chat, and waits for its answer', async () => {
    let answer = (_ok: boolean): void => {}
    vi.mocked(routeBotOpen).mockImplementation((_bot, _target, onResult) => {
      answer = onResult!
      return true
    })
    const replied = vi.fn()
    const reply = open(home, 'm-1').then((value) => (replied(), value))
    await vi.waitFor(() => expect(routeBotOpen).toHaveBeenCalledOnce())
    expect(vi.mocked(routeBotOpen).mock.lastCall![1]).toEqual({
      kind: 'chat',
      sessionId: 'root',
      itemId: 'm-1'
    })
    expect(replied).not.toHaveBeenCalled()
    answer(true)
    expect(await reply).toEqual({ requestId: 'r', ok: true, message: 'unknown' })

    const refused = open(home, 'm-1')
    await vi.waitFor(() => expect(routeBotOpen).toHaveBeenCalledTimes(2))
    answer(false)
    expect(await refused).toMatchObject({ ok: false })
    expect(openReviewedBotChat).not.toHaveBeenCalled()
    expect(useBotLinkItemTarget.getState().target).toBeNull()
    vi.mocked(routeBotOpen).mockReturnValue(false)
  })
})
