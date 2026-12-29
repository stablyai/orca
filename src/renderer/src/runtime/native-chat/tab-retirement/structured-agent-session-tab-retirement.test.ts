import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from '../../local-structured-session-tabs-sync/inventory-generation-fence'
import { applyLocalStructuredSessionTabSnapshots } from '../../local-structured-session-tabs-sync/snapshot-apply'
import { beginStructuredAgentSessionTabClose } from './structured-agent-session-tab-retirement'
import { retireStructuredAgentSessionTab } from './structured-agent-session-host-tab-retirement'
import {
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'

const { callRuntimeRpcMock, closeSessionMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  closeSessionMock: vi.fn<(...args: unknown[]) => Promise<unknown>>()
}))

vi.mock('../../rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const real = await importOriginal<typeof RuntimeRpcCallModule>()
  return {
    ...real,
    callRuntimeRpc: (...args: Parameters<typeof real.callRuntimeRpc>) =>
      args[0].kind === 'local' ? callRuntimeRpcMock(...args) : real.callRuntimeRpc(...args)
  }
})

vi.mock('../requests/structured-agent-session-close', () => ({
  closeStructuredAgentSession: (...args: unknown[]) => closeSessionMock(...args)
}))

const WORKTREE_ID = 'repo-1::/tmp/wt-1'
const REOPENED_TAB_ID = 'agent-chat-tab-v1-0b6f3c1e-reopened'

function reopenedChatSnapshot(snapshotVersion: number): RuntimeMobileSessionTabsResult {
  return makeSnapshot(
    [
      {
        type: 'agent-session',
        id: REOPENED_TAB_ID,
        sessionId: 'S',
        agent: 'claude',
        title: 'Automation run',
        isActive: false
      }
    ],
    {
      worktree: WORKTREE_ID,
      publicationEpoch: 'structured:1',
      snapshotVersion,
      activeGroupId: 'host-group',
      activeTabId: null,
      activeTabType: null,
      tabGroups: [{ id: 'host-group', activeTabId: null, tabOrder: [REOPENED_TAB_ID] }]
    }
  )
}

function reset(): void {
  resetWebSessionTabsSyncTestState()
  localStructuredSessionVersionByWorktree.clear()
  localStructuredSessionEpochHistoryByWorktree.clear()
  callRuntimeRpcMock.mockReset()
  closeSessionMock.mockReset()
  clearRuntimeCompatibilityCache()
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
}

describe('beginStructuredAgentSessionTabClose', () => {
  beforeEach(reset)
  afterEach(reset)

  it('closes the host row a reopened local chat tab mirrors, and a pre-close frame cannot bring it back', async () => {
    const mirrored = applyLocalStructuredSessionTabSnapshots(
      makeState({ activeWorktreeId: WORKTREE_ID }),
      [reopenedChatSnapshot(1)],
      undefined,
      1
    )
    const localTabId = mirrored.unifiedTabsByWorktree[WORKTREE_ID]?.[0]?.id
    expect(localTabId).toBe('structured-agent-session-S')
    callRuntimeRpcMock.mockResolvedValue({ closed: true })

    beginStructuredAgentSessionTabClose({
      target: { kind: 'local' },
      worktreeId: WORKTREE_ID,
      sessionId: 'S',
      tabId: localTabId,
      provisional: false,
      layoutOwner: {
        unifiedTabsByWorktree: mirrored.unifiedTabsByWorktree,
        groupsByWorktree: mirrored.groupsByWorktree,
        reorderUnifiedTabs: vi.fn()
      }
    })

    await vi.waitFor(() => expect(callRuntimeRpcMock).toHaveBeenCalled())
    expect(callRuntimeRpcMock).toHaveBeenCalledWith(
      { kind: 'local' },
      'session.tabs.close',
      expect.objectContaining({ tabId: REOPENED_TAB_ID, reason: 'user' })
    )
    expect(closeSessionMock).not.toHaveBeenCalled()

    const closedLocally = {
      ...mirrored,
      unifiedTabsByWorktree: { ...mirrored.unifiedTabsByWorktree, [WORKTREE_ID]: [] }
    }
    const afterStaleFrame = applyLocalStructuredSessionTabSnapshots(
      closedLocally,
      [reopenedChatSnapshot(2)],
      undefined,
      2
    )
    expect(afterStaleFrame.unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
  })

  const target = { kind: 'environment', environmentId: 'paired-host' } as const

  function installHost() {
    const received: {
      method: string
      params?: unknown
      expectedEnvironmentPairingRevision?: number
      expectedEnvironmentRuntimeId?: string
    }[] = []
    let revision = 1
    let capabilities = ['session-tabs.close-force.v1', 'session-tabs.close-pin-consent.v1']
    const pair = (nextRevision: number, pinConsent = true) => {
      revision = nextRevision
      capabilities = pinConsent ? capabilities : ['session-tabs.close-force.v1']
      replaceRuntimeEnvironmentRevisions([
        { id: target.environmentId, createdAt: 1, pairingRevision: revision }
      ])
      const response = createCompatibleRuntimeStatusResponse(`host-${revision}`)
      response.result.capabilities = capabilities
      markRuntimeEnvironmentCompatible(target.environmentId, response.result)
      return response
    }
    let status = pair(1)
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          call: async (request: (typeof received)[number]) => {
            if (request.expectedEnvironmentPairingRevision !== revision) {
              return {
                ok: false,
                error: { code: 'runtime_environment_changed', message: 'pairing changed' },
                _meta: status._meta
              }
            }
            if (request.method === 'status.get') {
              return status
            }
            received.push(request)
            return { ok: true, result: { closed: true }, _meta: status._meta }
          }
        }
      }
    })
    return {
      received,
      pair: (nextRevision: number, pinConsent?: boolean) => {
        status = pair(nextRevision, pinConsent)
      }
    }
  }

  function closePairedChat(pinConfirmed?: true): Promise<boolean> {
    return retireStructuredAgentSessionTab({
      target,
      worktreeId: WORKTREE_ID,
      sessionId: 'S',
      pinConfirmed,
      onError: () => {}
    })
  }

  it('sends only pin consent on the wire to a host advertising the split close protocol', async () => {
    const host = installHost()
    await expect(closePairedChat(true)).resolves.toBe(true)
    await expect(closePairedChat()).resolves.toBe(true)
    host.pair(2, false)
    await expect(closePairedChat(true)).resolves.toBe(true)
    const [confirmed, unconfirmed, older] = host.received
    expect(confirmed?.params).toHaveProperty('pinConfirmed', true)
    expect(confirmed?.params).not.toHaveProperty('force')
    expect(confirmed?.expectedEnvironmentRuntimeId).toBe('host-1')
    expect(unconfirmed?.params).not.toHaveProperty('pinConfirmed')
    expect(older?.params).not.toHaveProperty('pinConfirmed')
    expect(older?.params).not.toHaveProperty('force')
  })

  it('does not deliver a confirmed close after the environment is re-paired', async () => {
    const host = installHost()
    const close = closePairedChat(true)
    host.pair(2)
    await expect(close).resolves.toBe(false)
    expect(host.received).toEqual([])
  })
})
