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

function seedWorktree(id: string, extra: { instanceId?: string; createdAt?: number } = {}) {
  const worktree = {
    id,
    repoId: 'repo',
    path: id.slice(id.indexOf('::') + 2),
    branch: 'feat/reused',
    isMainWorktree: false,
    ...(extra.instanceId ? { instanceId: extra.instanceId } : {}),
    ...(extra.createdAt !== undefined ? { createdAt: extra.createdAt } : {})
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
    seedWorktree('repo::/tmp/reused-path', { instanceId: 'instance-new-replacement' })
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
    seedWorktree('repo::/tmp/ambiguous-path', { instanceId: 'instance-unknown' })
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

  it('reopens a legacy released PTY in its original checkout when createdAt predates worker startedAt', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    seedWorktree('repo::/tmp/original', { createdAt: 1_000 })
    callRuntimeRpcMock.mockResolvedValue({ location: null, lost: 'terminal' })
    openOrchestrationDispatchMock.mockResolvedValue(true)

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-legacy-pty',
        title: 'Legacy released PTY',
        worktreeId: 'repo::/tmp/original',
        chatSessionId: null,
        host: 'local'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        startedAt: 2_000,
        expectedHostId: 'local',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(openOrchestrationDispatchMock).toHaveBeenCalledTimes(1)
    expect(previews).toHaveLength(0)
  })

  it('refuses to call agentSession.reveal for a retained native chat on a replacement or ambiguous checkout', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    seedWorktree('repo::/tmp/reused-chat', { createdAt: 5_000 })
    callRuntimeRpcMock.mockResolvedValue({
      location: { kind: 'chat', sessionId: 'sess-chat-1', worktreeId: 'repo::/tmp/reused-chat' }
    })

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-chat-replaced',
        title: 'Retained chat attempt',
        worktreeId: 'repo::/tmp/reused-chat',
        chatSessionId: null,
        host: 'local'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        startedAt: 2_000,
        expectedHostId: 'local',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(activateStructuredMock).not.toHaveBeenCalled()
    expect(previews).toEqual([
      expect.objectContaining({
        botId: 'bot-a',
        dispatchId: 'disp-chat-replaced',
        expectedHostId: 'local'
      })
    ])
  })

  it('follows a pinned live pairedServer redirect before falling back to archive preview', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    useAppStore.setState({
      runtimeEnvironments: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seeds only environment id, name, and peerFingerprint fields read by pinned redirect.
        { id: 'env-paired-live', name: 'Live Box', peerFingerprint: 'fp-live-ok' } as never
      ]
    })
    callRuntimeRpcMock
      .mockResolvedValueOnce({
        location: null,
        pairedServer: 'env-paired-live',
        pairedServerFingerprint: 'fp-live-ok'
      })
      .mockResolvedValueOnce({
        location: { kind: 'terminal', handle: 'term-remote-live' }
      })
    focusTerminalMock.mockResolvedValue(true)

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-paired-live',
        title: 'Live paired worker',
        worktreeId: 'repo::/remote/live',
        chatSessionId: null,
        host: 'remote',
        hostEnvironmentId: 'env-paired-live'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        expectedHostId: 'runtime:env-paired-live',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(callRuntimeRpcMock).toHaveBeenNthCalledWith(
      2,
      { kind: 'environment', environmentId: 'env-paired-live' },
      'orchestration.partyLocation',
      { address: 'dispatch:disp-paired-live' },
      expect.anything()
    )
    expect(focusTerminalMock).toHaveBeenCalledWith(
      'term-remote-live',
      'env-paired-live',
      expect.objectContaining({ gone: expect.any(Function) }),
      undefined
    )
    expect(previews).toHaveLength(0)
  })

  it('refuses pairedServer redirect and opens archive preview when peerFingerprint mismatches', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    useAppStore.setState({
      runtimeEnvironments: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seeds only environment id, name, and peerFingerprint fields read by pinned redirect.
        {
          id: 'env-paired-mismatch',
          name: 'Other Box',
          peerFingerprint: 'fp-actual-different'
        } as never
      ]
    })
    callRuntimeRpcMock.mockResolvedValueOnce({
      location: null,
      pairedServer: 'env-paired-mismatch',
      pairedServerFingerprint: 'fp-expected-original'
    })

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-paired-mismatch',
        title: 'Mismatched paired worker',
        worktreeId: 'repo::/remote/other',
        chatSessionId: null,
        host: 'remote',
        hostEnvironmentId: 'env-paired-mismatch'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        expectedHostId: 'runtime:env-paired-mismatch',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)
    expect(focusTerminalMock).not.toHaveBeenCalled()
    expect(previews).toEqual([
      expect.objectContaining({
        botId: 'bot-a',
        dispatchId: 'disp-paired-mismatch',
        expectedHostId: 'runtime:env-paired-mismatch'
      })
    ])
  })

  it('refuses to call agentSession.reveal for a non-live retained native chat when checkout identity is ambiguous', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    seedWorktree('repo::/tmp/ambig-chat')
    callRuntimeRpcMock.mockResolvedValue({
      location: { kind: 'chat', sessionId: 'sess-chat-ambig', worktreeId: 'repo::/tmp/ambig-chat' }
    })

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-chat-ambig',
        title: 'Ambiguous retained chat',
        worktreeId: 'repo::/tmp/ambig-chat',
        chatSessionId: null,
        host: 'local'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        isLive: false,
        expectedHostId: 'local',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(activateStructuredMock).not.toHaveBeenCalled()
    expect(previews).toEqual([
      expect.objectContaining({
        botId: 'bot-a',
        dispatchId: 'disp-chat-ambig',
        expectedHostId: 'local'
      })
    ])
  })

  it('refuses pairedServer redirect and opens archive preview when pairedServerFingerprint is missing', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    useAppStore.setState({
      runtimeEnvironments: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seeds only environment id, name, and peerFingerprint fields read by pinned redirect.
        { id: 'env-unpinned', name: 'Unpinned Box', peerFingerprint: 'fp-some-box' } as never
      ]
    })
    callRuntimeRpcMock.mockResolvedValueOnce({
      location: null,
      pairedServer: 'env-unpinned'
    })

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-paired-unpinned',
        title: 'Unpinned paired worker',
        worktreeId: 'repo::/remote/unpinned',
        chatSessionId: null,
        host: 'remote',
        hostEnvironmentId: 'env-unpinned'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        expectedHostId: 'runtime:env-unpinned',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(callRuntimeRpcMock).toHaveBeenCalledTimes(1)
    expect(focusTerminalMock).not.toHaveBeenCalled()
    expect(previews).toEqual([
      expect.objectContaining({
        botId: 'bot-a',
        dispatchId: 'disp-paired-unpinned',
        expectedHostId: 'runtime:env-unpinned'
      })
    ])
  })

  it('follows a pinned live native chat redirect from a paired Bot home even under clock skew', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    seedWorktree('repo::/remote/skewed-chat', { createdAt: 9_999 })
    useAppStore.setState({
      runtimeEnvironments: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seeds only environment id, name, and peerFingerprint fields read by pinned redirect.
        { id: 'env-bot-home', name: 'Bot Home', peerFingerprint: 'fp-bot-home' } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seeds only environment id, name, and peerFingerprint fields read by pinned redirect.
        { id: 'env-exec-host', name: 'Exec Box', peerFingerprint: 'fp-exec-host' } as never
      ]
    })
    callRuntimeRpcMock
      .mockResolvedValueOnce({
        location: null,
        pairedServer: 'env-exec-remote-alias',
        pairedServerFingerprint: 'fp-exec-host'
      })
      .mockResolvedValueOnce({ peerFingerprint: 'fp-local' })
      .mockResolvedValueOnce({
        location: {
          kind: 'chat',
          sessionId: 'sess-live-paired-chat',
          worktreeId: 'repo::/remote/skewed-chat'
        },
        worktreeInstanceId: 'inst-exec-original'
      })
    activateStructuredMock.mockResolvedValue(true)

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-paired-home-chat',
        title: 'Live paired chat',
        worktreeId: 'repo::/remote/skewed-chat',
        chatSessionId: null,
        host: 'remote',
        hostEnvironmentId: 'env-exec-host'
      },
      { kind: 'environment', environmentId: 'env-bot-home' },
      undefined,
      {
        botId: 'bot-a',
        startedAt: 1_000,
        isLive: true,
        expectedHostId: 'runtime:env-exec-host',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(callRuntimeRpcMock).toHaveBeenNthCalledWith(
      3,
      { kind: 'environment', environmentId: 'env-exec-host' },
      'orchestration.partyLocation',
      { address: 'dispatch:disp-paired-home-chat' },
      expect.anything()
    )
    expect(activateStructuredMock).toHaveBeenCalledTimes(1)
    const remoteCallArgs = activateStructuredMock.mock.calls[0]?.[1]
    expect(remoteCallArgs?.deps?.reveal).toBeTypeOf('function')
    expect(previews).toHaveLength(0)
  })

  it('trusts authoritative host checkoutIdentity=exact even when worktree createdAt is 250ms past startedAt', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    seedWorktree('repo::/tmp/orig-250ms', { createdAt: 2_250 })
    callRuntimeRpcMock.mockResolvedValue({
      location: null,
      lost: 'terminal',
      checkoutIdentity: 'exact'
    })
    openOrchestrationDispatchMock.mockResolvedValue(true)

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-orig-250ms',
        title: 'Original checkout 250ms offset',
        worktreeId: 'repo::/tmp/orig-250ms',
        chatSessionId: null,
        host: 'local'
      },
      { kind: 'local' },
      undefined,
      {
        botId: 'bot-a',
        startedAt: 2_000,
        expectedHostId: 'local',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(openOrchestrationDispatchMock).toHaveBeenCalledTimes(1)
    expect(previews).toHaveLength(0)
  })

  it('follows a direct terminal answer from a paired Bot home when foreign alias matches pinned fingerprint', async () => {
    const previews: BotWorkerArchiveModalRequest[] = []
    useAppStore.setState({
      runtimeEnvironments: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seeds only environment id, name, and peerFingerprint fields read by pinned resolver.
        { id: 'env-bot-home', name: 'Bot Home', peerFingerprint: 'fp-bot-home' } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seeds only environment id, name, and peerFingerprint fields read by pinned resolver.
        { id: 'env-exec-host', name: 'Exec Box', peerFingerprint: 'fp-exec-host' } as never
      ]
    })
    callRuntimeRpcMock
      .mockResolvedValueOnce({
        location: {
          kind: 'terminal',
          handle: 'term-direct-foreign-alias',
          environmentId: 'alias-known-only-to-bot-home',
          peerFingerprint: 'fp-exec-host'
        }
      })
      .mockResolvedValueOnce({ peerFingerprint: 'fp-local' })
    focusTerminalMock.mockResolvedValue(true)

    const opened = await openOrchestrationWorker(
      {
        dispatchId: 'disp-direct-alias',
        title: 'Direct paired terminal',
        worktreeId: 'repo::/remote/direct',
        chatSessionId: null,
        host: 'remote',
        hostEnvironmentId: 'env-exec-host'
      },
      { kind: 'environment', environmentId: 'env-bot-home' },
      undefined,
      {
        botId: 'bot-a',
        isLive: true,
        expectedHostId: 'runtime:env-exec-host',
        openPreview: (request) => previews.push(request)
      }
    )

    expect(opened).toBe(true)
    expect(focusTerminalMock).toHaveBeenCalledWith(
      'term-direct-foreign-alias',
      'env-exec-host',
      expect.objectContaining({ gone: expect.any(Function) }),
      undefined
    )
    expect(previews).toHaveLength(0)
  })
})
