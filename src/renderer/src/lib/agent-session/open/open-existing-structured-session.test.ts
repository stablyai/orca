import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { openDesktopStructuredSession } from './activate-ai-vault-structured-session'
import { openSharedBotChat } from './shared-bot-chat-open'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn<(host: unknown, method: string, params?: unknown) => Promise<unknown>>(),
  sharedBotHostOf: vi.fn<(hostId: string) => unknown>()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (host: unknown, method: string, params?: unknown) =>
    mocks.rpc(host, method, params),
  callRuntimeRpcResponse: async (host: unknown, method: string, params?: unknown) => ({
    id: 'rpc-1',
    ok: true as const,
    result: await mocks.rpc(host, method, params)
  })
}))

vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  sharedBotHostOf: (hostId: string) => mocks.sharedBotHostOf(hostId)
}))

const WORKSPACE_ID = 'folder:sender-workspace'
const SESSION_ID = 'sender-session-1'

beforeEach(() => {
  mocks.rpc.mockReset()
  mocks.sharedBotHostOf.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ activeWorktreeId: WORKSPACE_ID, activeView: 'terminal' })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('openDesktopStructuredSessionInteraction caller intent handling', () => {
  it('preserves caller intent when opening a sender source via openDesktopStructuredSession', async () => {
    const tab = useAppStore.getState().createUnifiedTab(WORKSPACE_ID, 'agent-session', {
      entityId: SESSION_ID,
      label: 'Worker',
      activate: false
    })
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'orchestration.partyOpen' || method === 'orchestration.partyLocation') {
        return {
          location: { kind: 'chat', sessionId: SESSION_ID, worktreeId: WORKSPACE_ID }
        }
      }
      return {}
    })

    const result = await openDesktopStructuredSession(
      {
        kind: 'sender',
        party: { address: 'worker:w1', terminalHandle: null, orcaSessionId: null },
        messageIds: [],
        displayName: 'Worker'
      },
      { target: { kind: 'local' } }
    )

    expect(result).toEqual({
      kind: 'opened',
      target: { worktreeId: WORKSPACE_ID, sessionId: SESSION_ID },
      tab: { id: tab.id, sessionId: SESSION_ID, agent: undefined }
    })
    expect(useAppStore.getState().getActiveTab(WORKSPACE_ID)?.id).toBe(tab.id)
  })

  it('still cancels openSharedBotChat when the user switches workspace while a caller current predicate returns true', async () => {
    const sharedHostId = toRuntimeExecutionHostId('shared-env-1')
    mocks.sharedBotHostOf.mockImplementation((hostId) =>
      hostId === sharedHostId ? { environmentId: 'shared-env-1', link: 'live' } : null
    )
    const locateStarted = Promise.withResolvers<void>()
    const locate = Promise.withResolvers<unknown>()
    mocks.rpc.mockImplementation(async (_host, method) => {
      if (method === 'orchestration.partyLocation') {
        locateStarted.resolve()
        return locate.promise
      }
      return { ok: true }
    })

    const opening = openSharedBotChat({ hostId: sharedHostId }, WORKSPACE_ID, SESSION_ID, {
      current: () => true
    })

    await locateStarted.promise
    useAppStore.setState({ activeWorktreeId: 'folder:other-workspace', activeView: 'terminal' })
    locate.resolve({
      location: { kind: 'chat', sessionId: SESSION_ID, worktreeId: WORKSPACE_ID }
    })

    await expect(opening).resolves.toBe(false)
    expect(mocks.rpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'shared-env-1' },
      'orchestration.partyLocation',
      expect.anything()
    )
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      expect.anything(),
      'agentSession.reveal',
      expect.anything()
    )
  })
})
