import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { sharedFolderWorkspaceId } from '../../../shared/workspace/identity/shared-folder-workspace-id'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import {
  prepareSharedHostOutboundParams,
  scopeSharedHostWindowResponse
} from './shared-host-folder-scope'

const hoisted = vi.hoisted(() => {
  const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const wireCalls: { selector: string; method: string; params: unknown }[] = []
  const wireResponses = new Map<string, RuntimeRpcResponse<unknown>>()
  const streamCallbacks: {
    selector: string
    method: string
    params: unknown
    onEvent: (payload: { type: 'response'; response: RuntimeRpcResponse<unknown> }) => void
  }[] = []
  return { ipcHandlers, wireCalls, wireResponses, streamCallbacks }
})

vi.mock('electron', () => ({
  app: { focus: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      hoisted.ipcHandlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      hoisted.ipcHandlers.delete(channel)
    }
  }
}))

vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  markEnvironmentUsed: vi.fn(async () => {}),
  resolveEnvironment: vi.fn(async (_dir: string, selector: string) => ({
    id: selector,
    name: selector,
    createdAt: 1,
    updatedAt: 1,
    pairedDeviceId: 'dev-1',
    lastUsedAt: null,
    runtimeId: 'rt-1',
    pairingRevision: 1,
    endpoints: [
      {
        id: 'ep-1',
        kind: 'websocket',
        label: 'Test',
        endpoint: 'ws://127.0.0.1:1',
        deviceToken: 'tok-1'
      }
    ],
    preferredEndpointId: 'ep-1'
  }))
}))

vi.mock('./requests/runtime-environment-request-preparation', () => ({
  prepareFencedRuntimeRequest: vi.fn(async (_dir: string, id: string) => ({
    environment: {
      id,
      name: id,
      createdAt: 1,
      updatedAt: 1,
      pairedDeviceId: 'dev-1',
      lastUsedAt: null,
      runtimeId: 'rt-1',
      pairingRevision: 1,
      endpoints: [
        {
          id: 'ep-1',
          kind: 'websocket',
          label: 'Test',
          endpoint: 'ws://127.0.0.1:1',
          deviceToken: 'tok-1'
        }
      ],
      preferredEndpointId: 'ep-1'
    },
    expected: { pairingRevision: 1, runtimeId: 'rt-1' }
  }))
}))

vi.mock('./requests/runtime-environment-abortable-requests', () => ({
  sendRemoteRuntimeRequestAbortable: vi.fn(
    async (_conn: unknown, method: string, params: unknown) => {
      hoisted.wireCalls.push({ selector: 'wire', method, params })
      return (
        hoisted.wireResponses.get(method) ?? {
          id: method,
          ok: true,
          result: { echoed: params },
          _meta: { runtimeId: 'rt-1' }
        }
      )
    }
  ),
  sendRemoteRuntimeConnectionRequestAbortable: vi.fn(
    async (envId: string, _conn: unknown, method: string, params: unknown) => {
      hoisted.wireCalls.push({ selector: envId, method, params })
      return (
        hoisted.wireResponses.get(method) ?? {
          id: method,
          ok: true,
          result: { echoed: params },
          _meta: { runtimeId: 'rt-1' }
        }
      )
    }
  )
}))

vi.mock('./requests/runtime-environment-support-routing', () => ({
  shouldRouteCallBySupport: () => false,
  executeSupportRoutedCall: vi.fn(),
  shouldRouteSubscriptionBySupport: () => false,
  subscribeSupportRoutedRuntimeEnvironment: vi.fn()
}))

vi.mock('./managed-orcad/runtime-environment-managed-tunnel', () => ({
  resolveManagedRuntimeEnvironment: vi.fn(async (_dir: string, selector: string) => ({
    id: selector,
    name: selector,
    createdAt: 1,
    updatedAt: 1,
    pairedDeviceId: 'dev-1',
    lastUsedAt: null,
    runtimeId: 'rt-1',
    pairingRevision: 1,
    endpoints: [
      {
        id: 'ep-1',
        kind: 'websocket',
        label: 'Test',
        endpoint: 'ws://127.0.0.1:1',
        deviceToken: 'tok-1'
      }
    ],
    preferredEndpointId: 'ep-1'
  })),
  requireWslHostWithoutStart: vi.fn(),
  wakeIdleStoppedWslHost: vi.fn()
}))

vi.mock('../../../shared/remote-runtime/requests/remote-runtime-subscription-transport', () => ({
  subscribeRemoteRuntimeTransport: vi.fn(
    async (
      _conn: unknown,
      method: string,
      params: unknown,
      _timeout: unknown,
      callbacks: { onResponse: (response: RuntimeRpcResponse<unknown>) => void }
    ) => {
      hoisted.streamCallbacks.push({
        selector: 'wire',
        method,
        params,
        onEvent: (p) => callbacks.onResponse(p.response)
      })
      return { requestId: 'req-sub-1', sendBinary: () => true, close: () => {} }
    }
  )
}))

const SHARE_ID = 'share_alpha_1'
const SHARE_ENV = `shared-bot-${SHARE_ID}`
const PAIRED_ENV = 'env-paired-host-1'
const RAW_FOLDER_ID = '7a8b9c0d-1111-4222-8333-444455556666'
const SCOPED_FOLDER_ID = sharedFolderWorkspaceId(SHARE_ID, RAW_FOLDER_ID)
const BOT_ID = 'bot-release-1'
const ACCT_ID = 'acct-teammate-1'

const cleanups: (() => void)[] = []

afterEach(() => {
  hoisted.ipcHandlers.clear()
  hoisted.wireCalls.length = 0
  hoisted.wireResponses.clear()
  hoisted.streamCallbacks.length = 0
  for (const fn of cleanups.splice(0).toReversed()) {
    fn()
  }
})

describe('shared-host folder identity seam', () => {
  it('round-trips every filtered/composite/missed field by value: scoped in window, raw on wire', () => {
    const rawHostPayloads: { method: string; result: unknown }[] = [
      {
        method: 'bots.list',
        result: {
          bots: [{ id: BOT_ID, name: 'Release Helper', folderWorkspaceId: RAW_FOLDER_ID }]
        }
      },
      {
        method: 'folderWorkspace.list',
        result: {
          folderWorkspaces: [{ id: RAW_FOLDER_ID, name: 'Home', folderPath: '/srv/bots/home' }]
        }
      },
      {
        method: 'worktree.list',
        result: {
          worktrees: [
            {
              id: 'repo-1::/srv/wt/a',
              instanceId: 'inst-1',
              workspaceLineage: {
                parentWorkspaceKey: `folder:${RAW_FOLDER_ID}`,
                parentInstanceId: RAW_FOLDER_ID,
                childInstanceId: 'inst-1'
              }
            }
          ]
        }
      },
      {
        method: 'worktree.lineageList',
        result: {
          records: [
            {
              childWorkspaceKey: 'worktree:repo-1::/srv/wt/a',
              parentWorkspaceKey: `folder:${RAW_FOLDER_ID}`,
              parentInstanceId: RAW_FOLDER_ID
            }
          ]
        }
      },
      {
        method: 'session.tabs.subscribeAll',
        result: {
          type: 'snapshots',
          snapshots: [
            { worktree: `folder:${RAW_FOLDER_ID}`, tabs: [{ id: 't1', type: 'agent-session' }] }
          ]
        }
      },
      {
        method: 'layout.subscribe',
        result: {
          type: 'records',
          workspaces: [
            {
              key: `folder:${RAW_FOLDER_ID}`,
              change: 'layout',
              layout: { worktreeId: `folder:${RAW_FOLDER_ID}`, groups: [], tabs: [] }
            }
          ]
        }
      },
      {
        method: 'runtime.clientEvents.subscribe',
        result: {
          type: 'workspaceMetadataSet',
          set: { id: `runtime:${SHARE_ENV}|folder:${RAW_FOLDER_ID}` },
          worktreeId: `folder:${RAW_FOLDER_ID}`,
          workspaceKey: `folder:${RAW_FOLDER_ID}`,
          scopeKey: `id:folder:${RAW_FOLDER_ID}`,
          folderWorkspaceIds: [RAW_FOLDER_ID],
          scopeFolderWorkspaceIds: [RAW_FOLDER_ID],
          childWorkspaceKey: `folder:${RAW_FOLDER_ID}`,
          parentWorkspaceKey: `folder:${RAW_FOLDER_ID}`,
          handedPairedWorkspaces: [`folder:${RAW_FOLDER_ID}`],
          personKey: personWorkspaceKey({
            folderWorkspaceId: RAW_FOLDER_ID,
            botId: BOT_ID,
            accountId: ACCT_ID
          }),
          peerViewDevice: `peer-view:dev-9/${personWorkspaceKey({
            folderWorkspaceId: RAW_FOLDER_ID,
            botId: BOT_ID,
            accountId: ACCT_ID
          })}`,
          workspaces: {
            [`folder:${RAW_FOLDER_ID}`]: { active: true },
            [`runtime:${SHARE_ENV}|folder:${RAW_FOLDER_ID}`]: { unread: 1 }
          }
        }
      }
    ]

    for (const { method, result } of rawHostPayloads) {
      const inputJson = JSON.stringify(result)
      expect(inputJson).toContain(RAW_FOLDER_ID)

      const scopedResponse = scopeSharedHostWindowResponse(SHARE_ENV, method, {
        id: method,
        ok: true,
        result,
        _meta: { runtimeId: 'rt-1' }
      })
      expect(scopedResponse.ok).toBe(true)
      const scopedResult = scopedResponse.ok ? scopedResponse.result : null
      const scopedJson = JSON.stringify(scopedResult)

      // Every occurrence of the raw folder id in the window-bound payload must be preceded by `shared~<shareId>~`.
      const rawOccurrences = [...scopedJson.matchAll(new RegExp(RAW_FOLDER_ID, 'g'))]
      expect(rawOccurrences.length).toBeGreaterThan(0)
      const marker = `shared~${SHARE_ID}~`
      for (const match of rawOccurrences) {
        const idx = match.index ?? 0
        expect(scopedJson.slice(idx - marker.length, idx)).toBe(marker)
      }

      // Un-scoping back through the outbound seam must restore the exact original payload with zero `shared~`.
      const roundTripped = prepareSharedHostOutboundParams(SHARE_ENV, method, scopedResult)
      const roundTrippedJson = JSON.stringify(roundTripped)
      expect(roundTrippedJson).not.toContain('shared~')
      expect(roundTripped).toEqual(result)
    }

    // Free text mentioning unrelated `folder:notes` is never rewritten because `notes` is not a known folder id.
    const freeText = scopeSharedHostWindowResponse(SHARE_ENV, 'files.read', {
      id: 'files.read',
      ok: true,
      result: { content: 'folder:notes', note: `see folder:${RAW_FOLDER_ID} in docs` },
      _meta: { runtimeId: 'rt-1' }
    })
    expect(freeText.ok && freeText.result).toEqual({
      content: 'folder:notes',
      note: `see folder:${RAW_FOLDER_ID} in docs`
    })
  })

  it('trips the leak tripwire whenever a scoped folder id would reach a paired host or mismatched share', () => {
    // Paired host must never receive a shared-scoped id.
    expect(() =>
      prepareSharedHostOutboundParams(PAIRED_ENV, 'files.stat', {
        worktree: `folder:${SCOPED_FOLDER_ID}`
      })
    ).toThrow(/Refused outgoing scoped folder id/)

    // Mismatched share host must never receive another share's scoped id.
    expect(() =>
      prepareSharedHostOutboundParams('shared-bot-other_share', 'session.tabs.list', {
        worktree: `folder:${SCOPED_FOLDER_ID}`
      })
    ).toThrow(/Refused outgoing scoped folder id/)

    // Object keys carrying a leaked scoped id also trip.
    expect(() =>
      prepareSharedHostOutboundParams(PAIRED_ENV, 'layout.apply', {
        workspaces: { [`folder:${SCOPED_FOLDER_ID}`]: {} }
      })
    ).toThrow(/Refused outgoing scoped folder id/)

    // Multi-word chat prose mentioning a marker does not false-positive.
    expect(() =>
      prepareSharedHostOutboundParams(PAIRED_ENV, 'agentSession.sendTurn', {
        text: `Discussing shared~${SHARE_ID}~${RAW_FOLDER_ID} format in PR`
      })
    ).not.toThrow()
  })
})
