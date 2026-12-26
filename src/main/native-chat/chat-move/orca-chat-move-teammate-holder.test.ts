import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { StopChatForMove } from '../chat-deletion/orca-chat-delete'

const mocks = vi.hoisted(
  (): {
    host: unknown
    stopChat: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<boolean>>>
  } => ({
    host: null,
    stopChat: vi.fn<(...args: unknown[]) => Promise<boolean>>()
  })
)

vi.mock('../agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => mocks.host
}))
vi.mock('../chat-deletion/orca-chat-delete', () => ({
  STOP_ATTEMPTS: 3,
  chatLineage: () => ({ root: 'chat-1', records: [RECORD] }),
  inLanes: vi.fn(),
  ownsOpenDispatch: () => false,
  stopChat: mocks.stopChat
}))
vi.mock('../../bots/chats/bot-session-tabs', () => ({ botOfSession: () => undefined }))
vi.mock('../../provider-relay/app-provider-relays', () => ({
  keptProviderRelay: () => undefined,
  providerRelayRunLiveness: async () => 'gone'
}))
vi.mock('../agent-session-wire/delivery/structured-agent-session-queued-stop', () => ({
  unsettledQueuedMessages: async () => []
}))
vi.mock('../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication', () => ({
  agentSessionLeaseIsReleased: () => true
}))

const { moveOrcaChat } = await import('./orca-chat-move')

const RECORD = {
  sessionId: 'chat-1',
  provider: 'claude',
  lease: {},
  location: {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'repo-1::/a',
    workspaceKind: 'git-worktree'
  }
}

function setUp(holders: () => readonly string[]) {
  mocks.host = {
    deps: {
      store: {
        readOnly: false,
        getConversation: () => ({ ownerObservation: { claimStatus: 'released' } })
      }
    },
    hasSession: () => true,
    tabs: { isSessionTabVisible: () => true },
    conversation: async () => ({ journal: {} })
  }
  const rawRuntime = {
    ensureStructuredAgentSessionHost: async () => undefined,
    bots: {},
    workspaceLifecycle: null,
    parts: {
      chatHost: {
        structuredSessionLocations: {
          resolve: async () => ({ ...RECORD.location, workspaceId: 'repo-1::/b' })
        }
      }
    },
    chatTabPeople: vi.fn(holders)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double with only the runtime members moveOrcaChat reads before its stop.
  return rawRuntime as unknown as OrcaRuntimeService
}

describe('moveOrcaChat with an open chat', () => {
  beforeEach(() => {
    mocks.stopChat.mockReset()
  })

  it('does not stop a chat a teammate opened while the stop awaited', async () => {
    let teammateJoined = false
    const runtime = setUp(() => (teammateJoined ? ['owner', 'teammate'] : ['owner']))
    let admitted: boolean | undefined
    mocks.stopChat.mockImplementation(async (...args: unknown[]) => {
      teammateJoined = true
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moveOrcaChat passes StopChatForMove as stopChat's fourth argument.
      const forMove = args[3] as StopChatForMove
      admitted = forMove.admitClose({ sessionId: 'chat-1', state: 'idle' })
      return admitted
    })
    const result = await moveOrcaChat(runtime, 'chat-1', 'id:repo-1::/b', { closeOpen: true })
    expect(admitted).toBe(false)
    expect(result).toEqual({ outcome: 'refused', reason: 'open' })
  })

  it('admits the stop while the owner is the only holder', async () => {
    const runtime = setUp(() => ['owner'])
    let admitted: boolean | undefined
    mocks.stopChat.mockImplementation(async (...args: unknown[]) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: moveOrcaChat passes StopChatForMove as stopChat's fourth argument.
      const forMove = args[3] as StopChatForMove
      admitted = forMove.admitClose({ sessionId: 'chat-1', state: 'idle' })
      return false
    })
    await moveOrcaChat(runtime, 'chat-1', 'id:repo-1::/b', { closeOpen: true })
    expect(admitted).toBe(true)
  })
})
