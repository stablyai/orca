import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { toast } from 'sonner'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { openStructuredAgentSession } from '../../../shared/agent-session/view/open-structured-agent-session'
import { openOrchestrationWorker } from './open-orchestration-worker'
import type { BotWorkerArchiveModalRequest } from './bot-worker-archive-modal'

const callRuntimeRpcMock = vi.fn()
const focusTerminalMock = vi.fn()

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn()
  }
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

vi.mock('@/lib/agent-session/open/open-located-agent-message-sender', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    focusTerminal: (...args: unknown[]) => focusTerminalMock(...args)
  }
})

function rpcFailure(code: string, message: string, data?: Record<string, unknown>) {
  return new RuntimeRpcCallError(
    {
      id: 'req-1',
      ok: false,
      error: {
        code,
        message,
        ...(data ? { data } : {})
      }
    },
    { kind: 'local' }
  )
}

function seedOriginalWorktree() {
  useAppStore.setState({
    worktreesByRepo: {
      repo: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seeds only fields read by findFirstIndexedWorktree.
        {
          id: 'repo::/tmp/orig-path',
          repoId: 'repo',
          path: '/tmp/orig-path',
          branch: 'feat/test',
          isMainWorktree: false,
          instanceId: 'inst-orig'
        } as never
      ]
    },
    folderWorkspaces: []
  })
}

async function clickWorker(previews: BotWorkerArchiveModalRequest[]) {
  return openOrchestrationWorker(
    {
      dispatchId: 'disp-reopen-1',
      title: 'Worker attempt',
      worktreeId: 'repo::/tmp/orig-path',
      chatSessionId: null,
      host: 'local'
    },
    { kind: 'local' },
    undefined,
    {
      botId: 'bot-a',
      worktreeInstanceId: 'inst-orig',
      expectedHostId: 'local',
      openPreview: (req) => previews.push(req)
    }
  )
}

describe('openOrchestrationWorker reopen checkout mismatch fallback (#88729)', () => {
  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
    focusTerminalMock.mockReset()
    vi.mocked(toast.error).mockReset()
    seedOriginalWorktree()
  })

  it('opens read-only archive once when partyOpen rejects with checkout_identity_changed and effectsApplied=false', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    callRuntimeRpcMock
      .mockResolvedValueOnce({
        location: null,
        lost: 'terminal',
        checkoutIdentity: 'exact',
        worktreeInstanceId: 'inst-orig'
      })
      .mockRejectedValueOnce(
        rpcFailure('checkout_identity_changed', 'Checkout changed', { effectsApplied: false })
      )

    await clickWorker(previews)

    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)
    expect(callRuntimeRpcMock.mock.calls[1]?.[1]).toBe('orchestration.partyOpen')
    expect(focusTerminalMock).not.toHaveBeenCalled()
    expect(previews).toEqual([
      expect.objectContaining({
        botId: 'bot-a',
        dispatchId: 'disp-reopen-1',
        hostId: 'local',
        expectedHostId: 'local'
      })
    ])
  })

  it('does not open archive preview on uncertain checkout_identity_changed (missing or true effectsApplied)', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    callRuntimeRpcMock
      .mockResolvedValueOnce({
        location: null,
        lost: 'terminal',
        checkoutIdentity: 'exact',
        worktreeInstanceId: 'inst-orig'
      })
      .mockRejectedValueOnce(rpcFailure('checkout_identity_changed', 'Checkout changed'))

    await clickWorker(previews)

    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)
    expect(focusTerminalMock).not.toHaveBeenCalled()
    expect(previews).toHaveLength(0)

    callRuntimeRpcMock.mockReset()
    callRuntimeRpcMock
      .mockResolvedValueOnce({
        location: null,
        lost: 'terminal',
        checkoutIdentity: 'exact',
        worktreeInstanceId: 'inst-orig'
      })
      .mockRejectedValueOnce(
        rpcFailure('checkout_identity_changed', 'Checkout changed', { effectsApplied: true })
      )

    await clickWorker(previews)

    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)
    expect(focusTerminalMock).not.toHaveBeenCalled()
    expect(previews).toHaveLength(0)
  })

  it('does not open archive preview on ordinary worker_reopen_failed error', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    callRuntimeRpcMock
      .mockResolvedValueOnce({
        location: null,
        lost: 'terminal',
        checkoutIdentity: 'exact',
        worktreeInstanceId: 'inst-orig'
      })
      .mockRejectedValueOnce(
        rpcFailure('worker_reopen_failed', 'Failed to reopen', { effectsApplied: false })
      )

    await clickWorker(previews)

    expect(focusTerminalMock).not.toHaveBeenCalled()
    expect(previews).toHaveLength(0)
  })

  it('stops immediately on forbidden without relocating, reading transcript, or opening archive while showing permission toast', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    callRuntimeRpcMock
      .mockResolvedValueOnce({
        location: null,
        lost: 'terminal',
        checkoutIdentity: 'exact',
        worktreeInstanceId: 'inst-orig'
      })
      .mockRejectedValueOnce(
        rpcFailure('forbidden', 'Permission denied', { effectsApplied: false })
      )
      .mockResolvedValueOnce({
        location: null,
        lost: 'terminal',
        checkoutIdentity: 'exact',
        worktreeInstanceId: 'inst-orig'
      })

    const opened = await clickWorker(previews)

    expect(opened).toBe(false)
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(2)
    expect(callRuntimeRpcMock.mock.calls.map((call) => call[1])).toEqual([
      'orchestration.partyLocation',
      'orchestration.partyOpen'
    ])
    expect(focusTerminalMock).not.toHaveBeenCalled()
    expect(previews).toHaveLength(0)
    expect(toast.error).toHaveBeenCalledWith('Permission denied.')
  })

  it('preserves forbidden locate fallback for unrelated non-worker callers', async () => {
    const locate = vi.fn().mockResolvedValue({ location: { kind: 'terminal', handle: 'term-1' } })
    const open = vi.fn().mockRejectedValue({ code: 'forbidden' })
    const result = await openStructuredAgentSession(
      {
        kind: 'sender',
        party: { address: 'dispatch:disp-other', terminalHandle: null, orcaSessionId: null },
        messageIds: []
      },
      {
        locate,
        open,
        tabs: () => [],
        refresh: async () => {},
        activate: () => false,
        reveal: async () => ({ reason: 'unknown', beforeEffects: true })
      }
    )

    expect(open).toHaveBeenCalledTimes(1)
    expect(locate).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ kind: 'terminal', handle: 'term-1' })
  })

  it('focuses the reopened terminal normally when partyOpen succeeds on the original checkout', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    callRuntimeRpcMock
      .mockResolvedValueOnce({
        location: null,
        lost: 'terminal',
        checkoutIdentity: 'exact',
        worktreeInstanceId: 'inst-orig'
      })
      .mockResolvedValueOnce({
        location: { kind: 'terminal', handle: 'term-reopened-ok' }
      })
    focusTerminalMock.mockResolvedValue(true)

    const opened = await clickWorker(previews)

    expect(opened).toBe(true)
    expect(focusTerminalMock).toHaveBeenCalledTimes(1)
    expect(focusTerminalMock).toHaveBeenCalledWith(
      'term-reopened-ok',
      null,
      expect.anything(),
      undefined
    )
    expect(previews).toHaveLength(0)
  })
})
