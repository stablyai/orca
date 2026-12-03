import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  open: vi.fn(async () => true),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession: mocks.open
}))
vi.mock('@/lib/bot-group-catalog', () => ({
  BotGroupRoomUnavailableError: class extends Error {
    constructor(
      message: string,
      readonly userNotified: boolean
    ) {
      super(message)
    }
  }
}))

import { BotGroupRoomUnavailableError } from '@/lib/bot-group-catalog'
import { navigateResourceSessionToTab, openResourceChat } from './resource-session-navigation'

describe('opening a chat row', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.open.mockResolvedValue(true)
  })

  it('opens an ordinary chat locally via activateAiVaultStructuredSession', async () => {
    await openResourceChat('repo::/w1', 'chat-1')

    expect(mocks.open).toHaveBeenCalledWith(
      { structuredSession: { workspaceId: 'repo::/w1', sessionId: 'chat-1' } },
      undefined,
      { kind: 'local' }
    )
  })

  it('delegates a group member session directly to activateAiVaultStructuredSession with the resolved host', async () => {
    await openResourceChat('home::/bots', 'bot-group-member-a')
    await openResourceChat('home::/bots', 'bot-group-member-b', 'runtime:studio')

    expect(mocks.open.mock.calls).toEqual([
      [
        { structuredSession: { workspaceId: 'home::/bots', sessionId: 'bot-group-member-a' } },
        undefined,
        { kind: 'local' }
      ],
      [
        { structuredSession: { workspaceId: 'home::/bots', sessionId: 'bot-group-member-b' } },
        undefined,
        { kind: 'environment', environmentId: 'studio' }
      ]
    ])
  })

  it("opens a paired machine's chat on that machine", async () => {
    await openResourceChat('repo::/w1', 'chat-2', 'runtime:studio')

    expect(mocks.open).toHaveBeenCalledWith(
      { structuredSession: { workspaceId: 'repo::/w1', sessionId: 'chat-2' } },
      undefined,
      { kind: 'environment', environmentId: 'studio' }
    )
  })

  it('toasts BotGroupRoomUnavailableError only when the room home did not notify the user', async () => {
    mocks.open.mockRejectedValueOnce(new BotGroupRoomUnavailableError('Home unavailable', false))
    await openResourceChat('home::/bots', 'bot-group-member-a')

    mocks.open.mockRejectedValueOnce(new BotGroupRoomUnavailableError('Blocked path', true))
    await openResourceChat('home::/bots', 'bot-group-member-b')

    mocks.open.mockRejectedValueOnce(new Error('Unexpected open error'))
    await openResourceChat('repo::/w1', 'chat-3')

    expect(mocks.toastError.mock.calls).toEqual([['Home unavailable'], ['Unexpected open error']])
  })
})

describe('opening a terminal row', () => {
  const kept = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b'
  const removed = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d'

  it('focuses the pane only when its tab still has it', () => {
    const activate = vi.fn()
    const deps = {
      tabsByWorktree: { 'repo::/w1': [{ id: 'tab-1' }] },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: { type: 'leaf' as const, leafId: kept },
          activeLeafId: kept,
          expandedLeafId: null
        }
      },
      setActiveView: vi.fn(),
      activateAndRevealWorktree: vi.fn(),
      activateTabAndFocusPane: activate
    }
    navigateResourceSessionToTab('tab-1', `tab-1:${kept}`, deps)
    navigateResourceSessionToTab('tab-1', `tab-1:${removed}`, deps)

    expect(activate.mock.calls.map((call) => call[1])).toEqual([kept, null])
  })
})
