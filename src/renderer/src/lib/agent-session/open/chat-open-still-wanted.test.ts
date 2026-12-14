import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { chatOpenStillWanted, type ChatOpenView } from './chat-open-still-wanted'
import { openDesktopStructuredSessionInteraction } from './open-existing-structured-session'
import { activateAiVaultStructuredSession } from './activate-ai-vault-structured-session'

const rpc = vi.hoisted(() => vi.fn<(method: string) => Promise<unknown>>())

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_host: unknown, method: string) => rpc(method),
  callRuntimeRpcResponse: async (_host: unknown, method: string) => ({
    ok: true,
    result: await rpc(method)
  })
}))

const BOT_PAGE = 'folder:bot-home'
const THREAD_CHAT = { worktreeId: BOT_PAGE, sessionId: 'thread-chat' }
const view = (activeWorktreeId: string | null, tab: string | null): ChatOpenView => ({
  activeWorktreeId,
  focusedTabId: tab ? `tab-${tab}` : null,
  focusedSessionId: tab
})

beforeEach(() => {
  rpc.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

// Why: these fixtures seed tabs into one pane; keep them clear of lone-pane placement.
describe('a thread-chat open still waiting on its host', () => {
  it('yields to Home picked on the same bot page since it began', () => {
    expect(
      chatOpenStillWanted(view(BOT_PAGE, 'side-chat'), view(BOT_PAGE, 'home'), THREAD_CHAT)
    ).toBe(false)
  })

  it('lands when nothing was picked, or when the pick was the chat itself', () => {
    expect(chatOpenStillWanted(view(BOT_PAGE, 'home'), view(BOT_PAGE, 'home'), THREAD_CHAT)).toBe(
      true
    )
    expect(
      chatOpenStillWanted(view(BOT_PAGE, 'home'), view(BOT_PAGE, 'thread-chat'), THREAD_CHAT)
    ).toBe(true)
  })

  it('still opens a chat asked for from another workspace', () => {
    expect(chatOpenStillWanted(view('repo::a', 'x'), view('repo::a', 'x'), THREAD_CHAT)).toBe(true)
  })

  it('yields in openDesktopStructuredSessionInteraction when Home is picked in the same workspace before reveal resolves', async () => {
    useAppStore.setState({ activeWorktreeId: BOT_PAGE, activeView: 'terminal' })
    const sideTab = useAppStore.getState().createUnifiedTab(BOT_PAGE, 'agent-session', {
      placementFixed: true,
      entityId: 'side-chat',
      label: 'Side chat',
      activate: true
    })
    const homeTab = useAppStore.getState().createUnifiedTab(BOT_PAGE, 'agent-session', {
      placementFixed: true,
      entityId: 'home-chat',
      label: 'Home',
      activate: false
    })
    expect(useAppStore.getState().getActiveTab(BOT_PAGE)?.id).toBe(sideTab.id)

    const revealStarted = Promise.withResolvers<void>()
    const reveal = Promise.withResolvers<unknown>()
    const present = vi.fn()
    const activate = vi.fn(() => true)

    const opening = openDesktopStructuredSessionInteraction(
      {
        kind: 'history',
        structuredSession: { workspaceId: BOT_PAGE, sessionId: THREAD_CHAT.sessionId }
      },
      {
        target: { kind: 'local' },
        deps: {
          activate,
          locate: async () => ({
            location: { kind: 'chat', sessionId: THREAD_CHAT.sessionId, worktreeId: BOT_PAGE }
          }),
          tabs: (target) => {
            const found = (
              useAppStore.getState().unifiedTabsByWorktree[target.worktreeId] ?? []
            ).find((tab) => tab.entityId === target.sessionId)
            return found ? [{ id: found.id, sessionId: found.entityId }] : []
          },
          refresh: async () => {},
          reveal: async () => {
            revealStarted.resolve()
            await reveal.promise
            useAppStore.getState().createUnifiedTab(BOT_PAGE, 'agent-session', {
              placementFixed: true,
              entityId: THREAD_CHAT.sessionId,
              label: 'Slack thread',
              activate: false
            })
            return { worktreeId: BOT_PAGE, sessionId: THREAD_CHAT.sessionId }
          }
        },
        present
      }
    )

    await revealStarted.promise
    // User switches from side-chat to Home in the same bot workspace while the thread open is in flight.
    useAppStore.getState().activateTab(homeTab.id, { worktreeId: BOT_PAGE })

    reveal.resolve(undefined)
    await expect(opening).resolves.toEqual({ kind: 'superseded' })
    expect(activate).not.toHaveBeenCalled()
    expect(present).not.toHaveBeenCalled()
    expect(useAppStore.getState().getActiveTab(BOT_PAGE)?.entityId).toBe('home-chat')
  })

  it('yields in activateAiVaultStructuredSession when Home is picked in the same workspace before reveal finishes', async () => {
    useAppStore.setState({ activeWorktreeId: BOT_PAGE, activeView: 'terminal' })
    useAppStore.getState().createUnifiedTab(BOT_PAGE, 'agent-session', {
      placementFixed: true,
      entityId: 'side-chat',
      label: 'Side chat',
      activate: true
    })
    const homeTab = useAppStore.getState().createUnifiedTab(BOT_PAGE, 'agent-session', {
      placementFixed: true,
      entityId: 'home-chat',
      label: 'Home',
      activate: false
    })

    const revealStarted = Promise.withResolvers<void>()
    const reveal = Promise.withResolvers<unknown>()
    rpc.mockImplementation(async (method) => {
      if (method === 'orchestration.partyLocation') {
        return {
          location: { kind: 'chat', sessionId: THREAD_CHAT.sessionId, worktreeId: BOT_PAGE }
        }
      }
      if (method === 'agentSession.reveal') {
        revealStarted.resolve()
        return reveal.promise
      }
      return {}
    })

    const opening = activateAiVaultStructuredSession(
      { structuredSession: { workspaceId: BOT_PAGE, sessionId: THREAD_CHAT.sessionId } },
      undefined,
      { kind: 'local' }
    )

    await revealStarted.promise
    useAppStore.getState().activateTab(homeTab.id, { worktreeId: BOT_PAGE })
    useAppStore.getState().createUnifiedTab(BOT_PAGE, 'agent-session', {
      placementFixed: true,
      entityId: THREAD_CHAT.sessionId,
      label: 'Slack thread',
      activate: false
    })
    reveal.resolve({
      ok: true,
      sessionId: THREAD_CHAT.sessionId,
      workspaceId: BOT_PAGE,
      agent: 'codex'
    })

    await expect(opening).resolves.toBe(false)
    expect(useAppStore.getState().getActiveTab(BOT_PAGE)?.entityId).toBe('home-chat')
  })

  it('stays superseded when the user switches A -> B -> A before a slow reveal finishes', async () => {
    useAppStore.setState({ activeWorktreeId: BOT_PAGE, activeView: 'terminal' })
    const tabA = useAppStore.getState().createUnifiedTab(BOT_PAGE, 'agent-session', {
      placementFixed: true,
      entityId: 'chat-a',
      label: 'Chat A',
      activate: true
    })
    const tabB = useAppStore.getState().createUnifiedTab(BOT_PAGE, 'agent-session', {
      placementFixed: true,
      entityId: 'chat-b',
      label: 'Chat B',
      activate: false
    })

    const revealStarted = Promise.withResolvers<void>()
    const reveal = Promise.withResolvers<unknown>()
    const present = vi.fn()
    const activate = vi.fn(() => true)

    const opening = openDesktopStructuredSessionInteraction(
      {
        kind: 'history',
        structuredSession: { workspaceId: BOT_PAGE, sessionId: THREAD_CHAT.sessionId }
      },
      {
        target: { kind: 'local' },
        deps: {
          activate,
          locate: async () => ({
            location: { kind: 'chat', sessionId: THREAD_CHAT.sessionId, worktreeId: BOT_PAGE }
          }),
          tabs: (target) => {
            const found = (
              useAppStore.getState().unifiedTabsByWorktree[target.worktreeId] ?? []
            ).find((tab) => tab.entityId === target.sessionId)
            return found ? [{ id: found.id, sessionId: found.entityId }] : []
          },
          refresh: async () => {},
          reveal: async () => {
            revealStarted.resolve()
            await reveal.promise
            useAppStore.getState().createUnifiedTab(BOT_PAGE, 'agent-session', {
              placementFixed: true,
              entityId: THREAD_CHAT.sessionId,
              label: 'Slack thread',
              activate: false
            })
            return { worktreeId: BOT_PAGE, sessionId: THREAD_CHAT.sessionId }
          }
        },
        present
      }
    )

    await revealStarted.promise
    // Switch A -> B -> A while the thread reveal is pending; permission must not be restored.
    useAppStore.getState().activateTab(tabB.id, { worktreeId: BOT_PAGE })
    useAppStore.getState().activateTab(tabA.id, { worktreeId: BOT_PAGE })

    reveal.resolve(undefined)
    await expect(opening).resolves.toEqual({ kind: 'superseded' })
    expect(activate).not.toHaveBeenCalled()
    expect(present).not.toHaveBeenCalled()
    expect(useAppStore.getState().getActiveTab(BOT_PAGE)?.entityId).toBe('chat-a')
  })
})
