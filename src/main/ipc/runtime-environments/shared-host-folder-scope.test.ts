import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentSessionFingerprintConflict,
  computeAgentSessionPayloadFingerprint
} from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import {
  AttachParams,
  CreateIntentParams
} from '../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { sharedFolderWorkspaceId } from '../../../shared/workspace/identity/shared-folder-workspace-id'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { attachFingerprintFields } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { structuredAgentSessionCreateIntentFingerprint } from '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create-intent'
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

  it('re-signs agentSession.create and agentSession.ensure fingerprints so the host accepts new chats from the share row', () => {
    const createBase = {
      agent: 'claude' as const,
      worktree: `folder:${SCOPED_FOLDER_ID}`,
      envelope: {
        sessionId: 'sess-new-share-1',
        clientOperationId: 'op-create-1',
        expectedRuntimeFence: null,
        payloadFingerprint: '0'.repeat(64)
      }
    }
    const scopedCreateParams = {
      ...createBase,
      envelope: {
        ...createBase.envelope,
        payloadFingerprint: structuredAgentSessionCreateIntentFingerprint(
          CreateIntentParams.parse(createBase)
        )
      }
    }

    const wireCreate = prepareSharedHostOutboundParams(
      SHARE_ENV,
      'agentSession.create',
      scopedCreateParams
    )
    const parsedWireCreate = CreateIntentParams.parse(wireCreate)
    expect(parsedWireCreate.worktree).toBe(`folder:${RAW_FOLDER_ID}`)
    expect(
      agentSessionFingerprintConflict(
        parsedWireCreate.envelope,
        structuredAgentSessionCreateIntentFingerprint(parsedWireCreate)
      )
    ).toBeNull()

    // Tampered / pre-raw-signed digest must still fail host verification.
    const tamperedCreate = {
      ...scopedCreateParams,
      envelope: {
        ...scopedCreateParams.envelope,
        payloadFingerprint: structuredAgentSessionCreateIntentFingerprint(parsedWireCreate)
      }
    }
    const wireTampered = CreateIntentParams.parse(
      prepareSharedHostOutboundParams(SHARE_ENV, 'agentSession.create', tamperedCreate)
    )
    expect(
      agentSessionFingerprintConflict(
        wireTampered.envelope,
        structuredAgentSessionCreateIntentFingerprint(wireTampered)
      )
    ).not.toBeNull()

    // agentSession.ensure / attach path.
    const ensureBase = {
      provider: 'codex' as const,
      agent: 'codex' as const,
      runtimeKind: 'native' as const,
      accountHome: { variable: 'CODEX_HOME' as const, path: '/srv/codex-home' },
      providerHandle: { kind: 'codex' as const, threadId: 'thread-1' },
      location: {
        executionHostId: 'local' as const,
        wslDistro: null,
        workspaceId: `folder:${SCOPED_FOLDER_ID}`,
        workspaceKind: 'folder' as const
      },
      envelope: {
        sessionId: 'sess-ensure-share-1',
        clientOperationId: 'op-ensure-1',
        expectedRuntimeFence: null,
        payloadFingerprint: '0'.repeat(64)
      }
    }
    const parsedEnsureBefore = AttachParams.parse(ensureBase)
    const scopedEnsureParams = {
      ...ensureBase,
      envelope: {
        ...ensureBase.envelope,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.attach',
          sessionId: parsedEnsureBefore.envelope.sessionId,
          fields: attachFingerprintFields(parsedEnsureBefore)
        })
      }
    }

    const wireEnsure = AttachParams.parse(
      prepareSharedHostOutboundParams(SHARE_ENV, 'agentSession.ensure', scopedEnsureParams)
    )
    expect(wireEnsure.location.workspaceId).toBe(`folder:${RAW_FOLDER_ID}`)
    const expectedWireAttachFp = computeAgentSessionPayloadFingerprint({
      method: 'agentSession.attach',
      sessionId: wireEnsure.envelope.sessionId,
      fields: attachFingerprintFields(wireEnsure)
    })
    expect(agentSessionFingerprintConflict(wireEnsure.envelope, expectedWireAttachFp)).toBeNull()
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

  it('un-scopes main-side transport callers (drag-drop upload, doc preview, media preview) and keeps window observers raw', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-seam-test-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))

    const { callRuntimeEnvironment } =
      await import('./requests/runtime-environment-transport-routing')
    const { setSharedHostsOwner } =
      await import('../../bots/shared-with-me/runtime-environment-shared-hosts')
    const { registerRuntimeEnvironmentPassiveHandlers } =
      await import('./connectivity/runtime-environment-connectivity-handlers')
    const { subscribeRuntimeEnvironmentForDocument } =
      await import('./subscriptions/runtime-environment-document-subscription')

    // Verify answerSharedHostFirst receives raw params before the wire.
    const answerHereSeen: unknown[] = []
    setSharedHostsOwner({
      ready: async () => {},
      settled: async () => {},
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: phone grants are unused in answerSharedHostFirst test.
      phones: {} as never,
      endedAnswer: async () => null,
      answerHere: async (_sel, method, params) => {
        answerHereSeen.push({ method, params })
        if (method === 'agentSession.heldSend') {
          return {
            id: method,
            ok: true,
            result: { worktree: `folder:${RAW_FOLDER_ID}`, held: true },
            _meta: { runtimeId: 'rt-1' }
          }
        }
        return null
      }
    })
    cleanups.push(() => setSharedHostsOwner(null))

    // 1. Main-side direct callers (runtime-upload-file-stream, doc-preview-file-reader, remote-file-preview-reader).
    await callRuntimeEnvironment(dir, SHARE_ENV, 'files.writeBase64Chunk', {
      worktree: `folder:${SCOPED_FOLDER_ID}`,
      relativePath: 'report.txt',
      contentBase64: 'aGVsbG8=',
      append: false
    })
    await callRuntimeEnvironment(dir, SHARE_ENV, 'files.readChunk', {
      worktree: `id:folder:${SCOPED_FOLDER_ID}`,
      relativePath: 'preview.pdf',
      offset: 0,
      length: 64
    })
    await callRuntimeEnvironment(dir, SHARE_ENV, 'files.resolveTerminalPath', {
      worktree: `folder:${SCOPED_FOLDER_ID}`,
      pathText: '/srv/bots/home/image.png'
    })

    expect(hoisted.wireCalls).toHaveLength(3)
    expect(hoisted.wireCalls.map((c) => c.params)).toEqual([
      {
        worktree: `folder:${RAW_FOLDER_ID}`,
        relativePath: 'report.txt',
        contentBase64: 'aGVsbG8=',
        append: false
      },
      {
        worktree: `id:folder:${RAW_FOLDER_ID}`,
        relativePath: 'preview.pdf',
        offset: 0,
        length: 64
      },
      {
        worktree: `folder:${RAW_FOLDER_ID}`,
        pathText: '/srv/bots/home/image.png'
      }
    ])
    expect(JSON.stringify(answerHereSeen)).not.toContain('shared~')

    // 2. Window RPC call: main-side recordAnswer stays raw; window return value is scoped.
    const recordedAnswers: unknown[] = []
    hoisted.wireResponses.set('folderWorkspace.list', {
      id: 'folderWorkspace.list',
      ok: true,
      result: { folderWorkspaces: [{ id: RAW_FOLDER_ID, name: 'Home', folderPath: '/srv/home' }] },
      _meta: { runtimeId: 'rt-1' }
    })
    registerRuntimeEnvironmentPassiveHandlers(
      () => dir,
      () => null,
      (_env, _method, response) => recordedAnswers.push(response)
    )
    const callHandler = hoisted.ipcHandlers.get('runtimeEnvironments:call')!
    const heldReply = await callHandler(
      {},
      {
        selector: SHARE_ENV,
        method: 'agentSession.heldSend',
        params: { worktree: `folder:${SCOPED_FOLDER_ID}` }
      }
    )
    expect(heldReply).toMatchObject({
      ok: true,
      result: { worktree: `folder:${SCOPED_FOLDER_ID}`, held: true }
    })
    expect(answerHereSeen).toContainEqual({
      method: 'agentSession.heldSend',
      params: { worktree: `folder:${RAW_FOLDER_ID}` }
    })
    const windowReply = await callHandler(
      {},
      { selector: SHARE_ENV, method: 'folderWorkspace.list', params: undefined }
    )
    expect(windowReply).toMatchObject({
      ok: true,
      result: { folderWorkspaces: [{ id: SCOPED_FOLDER_ID }] }
    })
    expect(JSON.stringify(recordedAnswers[0])).toContain(RAW_FOLDER_ID)
    expect(JSON.stringify(recordedAnswers[0])).not.toContain('shared~')

    // 3. Window subscription stream: window gets scoped frame; associationObserver & recordLayoutFrame stay raw.
    const docSent: unknown[] = []
    const layoutFrames: unknown[] = []
    const assocFrames: unknown[] = []
    const ac = new AbortController()
    await subscribeRuntimeEnvironmentForDocument(
      {
        getUserDataPath: () => dir,
        remoteRuntimeSubscriptions: new Map(),
        pendingSubscriptions: new Map(),
        createAssociationObserver: () => ({
          observe: (frame) => assocFrames.push(frame),
          dispose: () => {}
        }),
        recordLayoutFrame: (_envId, _method, response) => layoutFrames.push(response)
      },
      {
        hostId: 1,
        isCurrent: () => true,
        isGone: () => false,
        send: (_channel, payload) => docSent.push(payload),
        watchRetirement: () => ({ signal: ac.signal, dispose: () => {} })
      },
      {
        subscriptionId: 'sub-tabs-1',
        selector: SHARE_ENV,
        method: 'session.tabs.subscribeAll',
        params: { worktree: `folder:${SCOPED_FOLDER_ID}` }
      }
    )

    expect(hoisted.streamCallbacks).toHaveLength(1)
    expect(hoisted.streamCallbacks[0]!.params).toEqual({ worktree: `folder:${RAW_FOLDER_ID}` })

    hoisted.streamCallbacks[0]!.onEvent({
      type: 'response',
      response: {
        id: 'session.tabs.subscribeAll',
        ok: true,
        result: {
          type: 'snapshots',
          snapshots: [{ worktree: `folder:${RAW_FOLDER_ID}`, tabs: [] }]
        },
        _meta: { runtimeId: 'rt-1' }
      }
    })
    expect(JSON.stringify(docSent)).toContain(`folder:${SCOPED_FOLDER_ID}`)
    expect(JSON.stringify(layoutFrames)).toContain(`folder:${RAW_FOLDER_ID}`)
    expect(JSON.stringify(layoutFrames)).not.toContain('shared~')
    ac.abort()
  })
})
