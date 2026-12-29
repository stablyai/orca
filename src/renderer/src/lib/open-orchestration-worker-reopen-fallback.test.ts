import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { openOrchestrationWorker } from './open-orchestration-worker'
import type { BotWorkerArchiveModalRequest } from './bot-worker-archive-modal'

const callRuntimeRpcMock = vi.fn()
const focusTerminalMock = vi.fn()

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

  it('does not open archive preview on uncertain checkout_identity_changed (missing effectsApplied=false)', async () => {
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

  it('does not open archive preview on forbidden permission refusal', async () => {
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

    await clickWorker(previews)

    expect(focusTerminalMock).not.toHaveBeenCalled()
    expect(previews).toHaveLength(0)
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
