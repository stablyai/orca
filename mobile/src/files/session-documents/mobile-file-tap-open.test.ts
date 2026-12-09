import { describe, expect, it, vi } from 'vitest'
import type { MobileFilePreviewHref } from '../preview/mobile-file-preview-route'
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
  const pushPreviewRoute = vi.fn<(href: MobileFilePreviewHref) => void>()
  const triggerOpenFeedback = vi.fn()
  const onOpenFailed = vi.fn<(failure: MobileFileTapFailure) => void>()

  openMobileFileTap({
    client: { sendRequest },
    hostId: 'host-1',
    worktreeId: overrides.worktreeId ?? 'wt-1',
    candidates: [{ pathText: overrides.pathText ?? '/workspaces/wt-1', line: null, column: null }],
    openWorkspace,
    pushPreviewRoute,
    openBrowser: vi.fn(),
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

  it('forwards readOnly=1 for regular absolute-file terminal artifacts without nativeChatContext', async () => {
    const calls = makeChatTapHarness(
      async () =>
        ok({
          worktree: 'wt-1',
          relativePath: null,
          absolutePath: '/tmp/outside-artifact.txt',
          exists: true,
          isDirectory: false,
          openTarget: {
            kind: 'absolute-file',
            provider: 'local',
            absolutePath: '/tmp/outside-artifact.txt',
            grantId: 'grant-ro-1',
            readOnly: true
          }
        }),
      { pathText: '/tmp/outside-artifact.txt' }
    )
    await flushMicrotasks()

    expect(calls.triggerOpenFeedback).toHaveBeenCalledTimes(1)
    expect(calls.pushPreviewRoute).toHaveBeenCalledWith({
      pathname: '/h/[hostId]/files/preview/[worktreeId]',
      params: expect.objectContaining({
        hostId: 'host-1',
        worktreeId: 'wt-1',
        source: 'terminalArtifact',
        absolutePath: '/tmp/outside-artifact.txt',
        grantId: 'grant-ro-1',
        readOnly: '1',
        pathText: '/tmp/outside-artifact.txt'
      })
    })
  })

  it('fails closed to readOnly=1 when absolute-file openTarget has malformed non-boolean readOnly', async () => {
    for (const malformedReadOnly of ['1', 1, {}, 'false', null]) {
      const calls = makeChatTapHarness(
        async () =>
          ok({
            worktree: 'wt-1',
            relativePath: null,
            absolutePath: '/tmp/malformed-ro.txt',
            exists: true,
            isDirectory: false,
            openTarget: {
              kind: 'absolute-file',
              provider: 'local',
              absolutePath: '/tmp/malformed-ro.txt',
              grantId: 'grant-malformed',
              readOnly: malformedReadOnly
            }
          }),
        { pathText: '/tmp/malformed-ro.txt' }
      )
      await flushMicrotasks()

      expect(calls.pushPreviewRoute).toHaveBeenCalledWith({
        pathname: '/h/[hostId]/files/preview/[worktreeId]',
        params: expect.objectContaining({
          source: 'terminalArtifact',
          grantId: 'grant-malformed',
          readOnly: '1'
        })
      })
    }
  })

  it('omits readOnly param when absolute-file openTarget explicitly sets readOnly false or omits it', async () => {
    for (const readOnly of [undefined, false]) {
      const calls = makeChatTapHarness(
        async () =>
          ok({
            worktree: 'wt-1',
            relativePath: null,
            absolutePath: '/workspaces/wt-1/writable.txt',
            exists: true,
            isDirectory: false,
            openTarget: {
              kind: 'absolute-file',
              provider: 'local',
              absolutePath: '/workspaces/wt-1/writable.txt',
              grantId: 'grant-rw',
              ...(readOnly !== undefined ? { readOnly } : {})
            }
          }),
        { pathText: '/workspaces/wt-1/writable.txt' }
      )
      await flushMicrotasks()

      expect(calls.pushPreviewRoute).toHaveBeenCalledTimes(1)
      const pushedHref = calls.pushPreviewRoute.mock.calls[0]?.[0]
      expect(pushedHref?.params.readOnly).toBeUndefined()
    }
  })
})
