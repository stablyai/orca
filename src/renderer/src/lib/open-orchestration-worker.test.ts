import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { openOrchestrationWorker } from './open-orchestration-worker'
import type { BotWorkerArchiveModalRequest } from './bot-worker-archive-modal'

const callRuntimeRpcMock = vi.fn()
const focusTerminalMock = vi.fn()
const openOrchestrationDispatchMock = vi.fn()
const activateStructuredMock = vi.fn()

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

vi.mock('@/lib/agent-session/open/open-agent-message-sender', () => ({
  openOrchestrationDispatch: (...args: unknown[]) => openOrchestrationDispatchMock(...args)
}))

vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    activateAiVaultStructuredSession: (...args: unknown[]) => activateStructuredMock(...args)
  }
})

function seedWorktree(id: string, instanceId?: string) {
  const worktree = {
    id,
    repoId: 'repo',
    path: id.slice(id.indexOf('::') + 2),
    branch: 'feat/reused',
    isMainWorktree: false,
    ...(instanceId ? { instanceId } : {})
  }
  useAppStore.setState({
    worktreesByRepo: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seeds only the worktree identity fields read by findFirstIndexedWorktree.
      repo: [worktree as never]
    },
    folderWorkspaces: []
  })
}

describe('openOrchestrationWorker read-only archive guard (#88729)', () => {
  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
    focusTerminalMock.mockReset()
    openOrchestrationDispatchMock.mockReset()
    activateStructuredMock.mockReset()
    useAppStore.setState({ worktreesByRepo: {}, folderWorkspaces: [] })
  })

  it('opens archive preview instead of mutating partyOpen when a replacement checkout reuses the same path and branch', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    seedWorktree('repo::/tmp/reused-path', 'instance-new-replacement')
    callRuntimeRpcMock.mockResolvedValue({ location: null, lost: 'terminal' })

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-old',
        title: 'Closed attempt',
        worktreeId: 'repo::/tmp/reused-path',
        chatSessionId: null,
        host: 'local'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        branch: 'feat/reused',
        worktreeInstanceId: 'instance-original',
        expectedHostId: 'local',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(callRuntimeRpcMock).toHaveBeenCalledWith(
      { kind: 'local' },
      'orchestration.partyLocation',
      { address: 'dispatch:disp-old' },
      expect.anything()
    )
    expect(openOrchestrationDispatchMock).not.toHaveBeenCalled()
    expect(previews).toEqual([
      expect.objectContaining({
        botId: 'bot-a',
        dispatchId: 'disp-old',
        branch: 'feat/reused',
        expectedHostId: 'local'
      })
    ])
  })

  it('fails safe to archive preview when checkout identity is ambiguous and when a missing settled worker has no lost marker', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    seedWorktree('repo::/tmp/ambiguous-path', 'instance-unknown')
    callRuntimeRpcMock.mockResolvedValue({ location: null })

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-missing',
        title: 'Missing settled worker',
        worktreeId: 'repo::/tmp/ambiguous-path',
        chatSessionId: null,
        host: 'local'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        branch: 'feat/reused',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(openOrchestrationDispatchMock).not.toHaveBeenCalled()
    expect(previews).toHaveLength(1)
    expect(previews[0]?.dispatchId).toBe('disp-missing')
  })

  it('preserves normal live terminal focus without calling partyOpen or opening archive preview', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    callRuntimeRpcMock.mockResolvedValue({
      location: { kind: 'terminal', handle: 'term-live-1' }
    })
    focusTerminalMock.mockResolvedValue(true)

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-live',
        title: 'Live worker',
        worktreeId: 'repo::/tmp/live',
        chatSessionId: null,
        host: 'local'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(focusTerminalMock).toHaveBeenCalledWith(
      'term-live-1',
      null,
      expect.objectContaining({ gone: expect.any(Function) }),
      undefined
    )
    expect(openOrchestrationDispatchMock).not.toHaveBeenCalled()
    expect(previews).toHaveLength(0)
  })

  it('pins expectedHostId to pairedServer from partyLocation when opening archive preview for a remote-owned worker', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    callRuntimeRpcMock.mockResolvedValue({
      location: null,
      pairedServer: 'env-paired-42'
    })

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-remote',
        title: 'Remote attempt',
        worktreeId: 'repo::/remote/deleted',
        chatSessionId: null,
        host: 'remote',
        hostEnvironmentId: 'env-paired-42'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(openOrchestrationDispatchMock).not.toHaveBeenCalled()
    expect(previews).toEqual([
      expect.objectContaining({
        botId: 'bot-a',
        hostId: 'local',
        expectedHostId: 'runtime:env-paired-42',
        dispatchId: 'disp-remote'
      })
    ])
  })
})
