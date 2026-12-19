import { describe, expect, it, vi } from 'vitest'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import { openMobileFileTap, type MobileFileTapFailure } from './mobile-file-tap-open'

type SendRequest = UnvalidatedRpcRequestPort['sendRequest']

function ok(result: unknown): RpcResponse {
  return { id: 'req-1', ok: true, result }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

function makeChatTapHarness(
  sendRequest: SendRequest,
  overrides: {
    pathText?: string
    worktreeId?: string
    sourceAuthorityCurrent?: boolean
  } = {}
) {
  const openWorkspace = vi.fn<(worktreeId: string) => void>()
  const pushPreviewRoute = vi.fn()
  const triggerOpenFeedback = vi.fn()
  const onOpenFailed = vi.fn<(failure: MobileFileTapFailure) => void>()

  openMobileFileTap({
    client: { sendRequest },
    hostId: 'host-1',
    worktreeId: overrides.worktreeId ?? 'wt-1',
    candidates: [{ pathText: overrides.pathText ?? '/workspaces/wt-1', line: null, column: null }],
    openWorkspace,
    pushPreviewRoute,
    triggerOpenFeedback,
    fetchSessionTabs: vi.fn(async () => {}),
    getSessionTabs: () => [],
    getActiveSessionTabId: () => 'tab-1',
    getActivationState: (activated) => ({
      activated,
      activationSeq: 1,
      latestActivationSeq: 1,
      sourceTerminalHandle: null,
      activeTerminalHandle: null,
      sourceSessionTabId: 'tab-1',
      activeSessionTabId: 'tab-1',
      activeTabType: 'agent-session',
      sourceNavigationGeneration: 0,
      activeNavigationGeneration: 0,
      sourceAuthorityCurrent: overrides.sourceAuthorityCurrent ?? true
    }),
    switchSessionTab: vi.fn(),
    scheduleDelayedAction: vi.fn(),
    onOpenFailed
  })

  return { openWorkspace, pushPreviewRoute, triggerOpenFeedback, onOpenFailed }
}

describe('openMobileFileTap', () => {
  it('treats tapping the current workspace root as a silent no-op with light haptic', async () => {
    const calls = makeChatTapHarness(async () =>
      ok({
        worktree: 'wt-1',
        relativePath: '',
        absolutePath: '/workspaces/wt-1',
        exists: true,
        isDirectory: true
      })
    )
    await flushMicrotasks()

    expect(calls.triggerOpenFeedback).toHaveBeenCalledTimes(1)
    expect(calls.openWorkspace).not.toHaveBeenCalled()
    expect(calls.pushPreviewRoute).not.toHaveBeenCalled()
    expect(calls.onOpenFailed).not.toHaveBeenCalled()
  })

  it('opens a different workspace root with light haptic and no failure', async () => {
    const calls = makeChatTapHarness(
      async () =>
        ok({
          worktree: 'wt-2',
          relativePath: '',
          absolutePath: '/workspaces/wt-2',
          exists: true,
          isDirectory: true
        }),
      { pathText: '/workspaces/wt-2' }
    )
    await flushMicrotasks()

    expect(calls.triggerOpenFeedback).toHaveBeenCalledTimes(1)
    expect(calls.openWorkspace).toHaveBeenCalledWith('wt-2')
    expect(calls.onOpenFailed).not.toHaveBeenCalled()
  })

  it('reports a failed timeout message instead of an empty unresolved failure when lookup times out', async () => {
    const calls = makeChatTapHarness(
      async () => {
        throw new Error('Request timed out: files.resolveTerminalPath')
      },
      { pathText: '/workspaces/wt-2' }
    )
    await flushMicrotasks()

    expect(calls.openWorkspace).not.toHaveBeenCalled()
    expect(calls.onOpenFailed).toHaveBeenCalledWith({
      kind: 'failed',
      pathText: '/workspaces/wt-2',
      message: 'Timed out opening /workspaces/wt-2'
    })
  })

  it('drops a late timeout or own-root reply once the source screen authority is no longer current', async () => {
    const timedOut = makeChatTapHarness(
      async () => {
        throw new Error('Request timed out: files.resolveTerminalPath')
      },
      { pathText: '/workspaces/wt-2', sourceAuthorityCurrent: false }
    )
    const ownRoot = makeChatTapHarness(
      async () =>
        ok({
          worktree: 'wt-1',
          relativePath: '',
          absolutePath: '/workspaces/wt-1',
          exists: true,
          isDirectory: true
        }),
      { sourceAuthorityCurrent: false }
    )
    await flushMicrotasks()

    expect(timedOut.onOpenFailed).not.toHaveBeenCalled()
    expect(ownRoot.triggerOpenFeedback).not.toHaveBeenCalled()
    expect(ownRoot.openWorkspace).not.toHaveBeenCalled()
    expect(ownRoot.onOpenFailed).not.toHaveBeenCalled()
  })

  it('opens a local workspace HTML file through files.open, not a file: browser tab the host refuses', async () => {
    const sendRequest = vi.fn<SendRequest>(async (method) =>
      method === 'files.open'
        ? ok({ opened: true })
        : ok({
            worktree: 'wt-1',
            relativePath: 'outputs/report.html',
            absolutePath: '/workspaces/wt-1/outputs/report.html',
            exists: true,
            isDirectory: false,
            openTarget: {
              kind: 'worktree-file',
              provider: 'local',
              relativePath: 'outputs/report.html',
              absolutePath: '/workspaces/wt-1/outputs/report.html'
            }
          })
    )
    const calls = makeChatTapHarness(sendRequest, { pathText: 'outputs/report.html' })
    await flushMicrotasks()

    expect(sendRequest).toHaveBeenCalledWith(
      'files.open',
      { worktree: 'id:wt-1', relativePath: 'outputs/report.html' },
      expect.anything()
    )
    expect(calls.onOpenFailed).not.toHaveBeenCalled()
  })

  it('marks open-stage failures as resolved so guess-only $ files still report open errors', async () => {
    const calls = makeChatTapHarness(
      async (method) =>
        method === 'files.open'
          ? ok({ opened: false })
          : ok({
              worktree: 'wt-1',
              relativePath: 'src/routes/$postId.tsx',
              absolutePath: '/workspaces/wt-1/src/routes/$postId.tsx',
              exists: true,
              isDirectory: false
            }),
      { pathText: 'src/routes/$postId.tsx' }
    )
    await flushMicrotasks()

    expect(calls.onOpenFailed).toHaveBeenCalledWith({
      kind: 'failed',
      pathText: 'src/routes/$postId.tsx',
      resolved: true
    })
  })
})
