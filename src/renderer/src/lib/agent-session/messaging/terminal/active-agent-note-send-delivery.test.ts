import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sendPromptWithGuardedPasteAndEnter } from './active-agent-note-send-delivery'

const mocks = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(),
  waitForAgentPasteEnterDelay: vi.fn(async () => {})
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: mocks.callRuntimeRpc
}))
vi.mock('../paste/agent-paste-draft', () => ({}))
vi.mock('../paste/agent-paste-enter-delay', () => ({
  resolvePasteIngestHostPlatform: () => 'linux',
  waitForAgentPasteEnterDelay: mocks.waitForAgentPasteEnterDelay
}))
vi.mock(
  '@/components/terminal-pane/pty-transport/host-ownership/pty-owner-machine-platform',
  () => ({
    resolveRemotePtyOwnerMachine: () => null
  })
)

const TARGET = { kind: 'local' } as const
const TERMINAL = { handle: 'term-note' }
type AgentStatusState = 'working' | 'permission' | 'idle' | null
type SendParams = { terminal: string; text?: string; enter?: boolean }

let statuses: { isRunningAgent: boolean; status: AgentStatusState }[]
let sends: SendParams[]

const start = (
  initial: { isRunningAgent: boolean; status: AgentStatusState },
  afterWait: { isRunningAgent: boolean; status: AgentStatusState }
): void => {
  statuses = [initial, afterWait]
  sends = []
  mocks.callRuntimeRpc.mockImplementation(
    async (_target: unknown, method: string, params: SendParams) => {
      if (method === 'terminal.agentStatus') {
        const status = statuses.shift()
        if (!status) {
          throw new Error('unexpected readiness check')
        }
        return { agentStatus: { handle: TERMINAL.handle, ...status } }
      }
      if (method === 'terminal.send') {
        sends.push(params)
        return { send: { handle: TERMINAL.handle, accepted: true, bytesWritten: 1 } }
      }
      throw new Error(`unexpected method: ${method}`)
    }
  )
}

const sentEnter = (): boolean => sends.some((params) => params.enter === true)

beforeEach(() => {
  mocks.callRuntimeRpc.mockReset()
  mocks.waitForAgentPasteEnterDelay.mockClear()
})

describe('sendPromptWithGuardedPasteAndEnter after the paste wait', () => {
  const sendable = { isRunningAgent: true, status: 'idle' as const }

  it('skips Enter when the agent stopped during the paste wait', async () => {
    start(sendable, { isRunningAgent: false, status: null })

    await expect(
      sendPromptWithGuardedPasteAndEnter(TARGET, TERMINAL, 'note', { allowLegacyFallback: false })
    ).resolves.toEqual({ status: 'partial-submit-failed', code: 'submit-readiness-lost' })

    expect(sends).toHaveLength(1)
    expect(sentEnter()).toBe(false)
  })

  it('skips Enter when the agent entered permission during the paste wait', async () => {
    start(sendable, { isRunningAgent: true, status: 'permission' })

    await expect(
      sendPromptWithGuardedPasteAndEnter(TARGET, TERMINAL, 'note', { allowLegacyFallback: false })
    ).resolves.toEqual({ status: 'partial-submit-failed', code: 'submit-readiness-lost' })

    expect(sends).toHaveLength(1)
    expect(sentEnter()).toBe(false)
  })

  it('skips Enter when the send permission is refused after the paste wait', async () => {
    start(sendable, sendable)
    let sentAtRecheck = -1
    const recheckSendPermission = vi.fn(() => {
      sentAtRecheck = sends.length
      return {
        status: 'partial-submit-failed' as const,
        code: 'terminal-send-approval-unseen' as const
      }
    })

    await expect(
      sendPromptWithGuardedPasteAndEnter(TARGET, TERMINAL, 'note', {
        allowLegacyFallback: false,
        recheckSendPermission
      })
    ).resolves.toEqual({
      status: 'partial-submit-failed',
      code: 'terminal-send-approval-unseen'
    })

    expect(recheckSendPermission).toHaveBeenCalledTimes(1)
    expect(sentAtRecheck).toBe(1)
    expect(sentEnter()).toBe(false)
  })

  it('sends Enter after both post-wait checks still allow it', async () => {
    start(sendable, sendable)
    const recheckSendPermission = vi.fn(() => null)

    await expect(
      sendPromptWithGuardedPasteAndEnter(TARGET, TERMINAL, 'note', {
        allowLegacyFallback: false,
        recheckSendPermission
      })
    ).resolves.toEqual({ status: 'sent' })

    expect(recheckSendPermission).toHaveBeenCalledTimes(1)
    expect(sends).toHaveLength(2)
    expect(sends[1]).toMatchObject({ terminal: TERMINAL.handle, enter: true })
  })
})
