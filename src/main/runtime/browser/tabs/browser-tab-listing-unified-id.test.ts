import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { isStreamingMethod, type RpcMethod, type RpcRegistry } from '../../rpc/core'
import { admitRpcRequest } from '../../rpc/dispatch/rpc-request-admission-prologue'
import { getRuntimeBrowserPageRegistry } from '../client-pages/runtime-browser-page-registry'
import { resolveBrowserPageAlias, resolveBrowserPageReference } from './browser-page-alias'

const entry = {
  browserPageId: 'page-1',
  unifiedTabId: 'tab-1',
  browserWorkspaceId: 'bws-1',
  worktreeId: 'repo::/w',
  title: 'Google',
  url: 'https://www.google.com/',
  loadError: null,
  certificateFailure: null
}

describe('browser tab listing unifiedTabId and alias resolution', () => {
  it('resolves aliases scoped to the requested worktree without leaking other worktrees', async () => {
    const host = {
      getAgentBrowserBridge: () => null,
      resolveWorkspaceSelector: async (selector: string) => ({ id: selector }),
      readBrowserTabBar: (worktreeId?: string) => (worktreeId === 'repo::/other' ? [] : [entry])
    }
    expect(resolveBrowserPageAlias(host, 'tab-1', 'repo::/w')).toBe('page-1')
    await expect(resolveBrowserPageReference(host, 'tab-1', 'repo::/w')).resolves.toBe('page-1')
    await expect(resolveBrowserPageReference(host, 'tab-1', 'repo::/other')).resolves.toBe('tab-1')
  })

  it('refuses a teammate addressing another person’s client page by copied unifiedTabId', async () => {
    const worktreeId = 'folder:shared-1'
    const placement = {
      kind: 'client' as const,
      browserHostClientId: 'owner-host',
      browserHostGeneration: 1,
      pageHostGeneration: 1
    }
    const store = partialRuntimeStore({
      getProjectGroups: () => [],
      getFolderWorkspaces: () => [
        {
          id: 'shared-1',
          projectGroupId: 'grp-1',
          name: 'Shared',
          folderPath: '/shared',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      getBots: () => []
    })
    const runtime = new OrcaRuntimeService(store)
    getRuntimeBrowserPageRegistry(runtime).publishClientPage({
      browserPageId: 'page-owner-1',
      workspaceId: worktreeId,
      browserProfileId: 'default',
      executionHostKey: 'local',
      placement,
      pairedDeviceId: 'owner-desk',
      url: 'https://owner.example.com/',
      title: 'Owner Page',
      loading: false,
      active: true
    })
    runtime.parts.tabs.mobileSessionTabsByWorktree.set(worktreeId, {
      worktree: worktreeId,
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: 'tab-owner-1',
      activeTabType: 'browser',
      tabs: [
        {
          type: 'browser',
          id: 'tab-owner-1',
          title: 'Owner Page',
          browserWorkspaceId: 'bws-owner-1',
          browserPageId: 'page-owner-1',
          placement,
          url: 'https://owner.example.com/',
          loading: false,
          canGoBack: false,
          canGoForward: false,
          isActive: true
        }
      ]
    })
    const method: RpcMethod = {
      name: 'browser.tabClose',
      permission: 'workspace',
      share: 'not-shared',
      callers: { phone: 'refused', teammate: 'refused' },
      params: z.looseObject({ page: z.string(), worktree: z.string() }),
      handler: async () => ({ closed: true })
    }
    const registry: RpcRegistry = new Map([[method.name, method]])
    const result = await admitRpcRequest(
      {
        runtime,
        registry,
        meta: { runtimeId: 'rt-1' }
      },
      {
        id: 'req-1',
        authToken: '',
        method: 'browser.tabClose',
        params: { page: 'tab-owner-1', worktree: `id:${worktreeId}` }
      },
      {
        pairedDeviceId: 'mate-desk',
        callerScope: {
          kind: 'bot-share',
          botId: 'bot-1',
          accountId: 'usr_mate',
          workspaceTier: true
        }
      },
      (candidate): candidate is RpcMethod => !isStreamingMethod(candidate)
    )
    expect(result).toMatchObject({
      rejected: { ok: false, error: { code: 'forbidden' } }
    })
  })
})
