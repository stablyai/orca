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
import {
  bindPairedTeammateView,
  clearPairedTeammateViews
} from '../../../shared/remote-runtime/pairing/paired-teammate-views'
import {
  parseSharedFolderWorkspaceId,
  sharedFolderWorkspaceId
} from '../../../shared/workspace/identity/shared-folder-workspace-id'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../shared/workspace/identity/teammate-view-owner-name'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { attachFingerprintFields } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { structuredAgentSessionCreateIntentFingerprint } from '../../runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create-intent'
import {
  clearSharedHostFolderScopeState,
  prepareSharedHostOutboundParams,
  scopeSharedHostWindowResponse,
  SharedFolderScopeLeakError
} from './shared-host-folder-scope'
import { keptSharedHostRegistry } from '../../bots/shared-with-me/shared-bot-host-key'
import {
  newSharedBotHostEntry,
  SharedBotHostStore
} from '../../bots/shared-with-me/shared-bot-host-store'
import { createNotificationDeliveryService } from '../../notifications/notification-delivery-service'
import type { NotificationSettings } from '../../../shared/notifications/notification-settings-types'

const TEST_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true,
  agentTaskComplete: true,
  agentNeedsInput: true,
  terminalBell: true,
  suppressWhenFocused: false,
  customSoundId: 'system',
  customSoundPath: null,
  customSoundVolume: 1,
  mutedNotificationSourceIds: [],
  notifyHiddenWorkspaces: true,
  dockUnreadBadge: true
}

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
  const notificationClicks: (() => void)[] = []
  const sentToWindow: { channel: string; payload: unknown }[] = []
  return {
    ipcHandlers,
    wireCalls,
    wireResponses,
    streamCallbacks,
    notificationClicks,
    sentToWindow
  }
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
  },
  Notification: class MockNotification {
    static isSupported = () => true
    constructor(public options: Record<string, unknown>) {}
    on(event: string, listener: () => void) {
      if (event === 'click') {
        hoisted.notificationClicks.push(listener)
      }
    }
    removeListener() {}
    show() {}
    close() {}
  }
}))

vi.mock('../ui', () => ({
  getTrustedUIRendererWindow: () => ({
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, payload: unknown) => {
        hoisted.sentToWindow.push({ channel, payload })
      }
    }
  })
}))

vi.mock('../../window/activation/focus-existing-window', () => ({
  safelyRevealWindow: vi.fn()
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
  clearSharedHostFolderScopeState()
  clearPairedTeammateViews()
  hoisted.ipcHandlers.clear()
  hoisted.wireCalls.length = 0
  hoisted.wireResponses.clear()
  hoisted.streamCallbacks.length = 0
  hoisted.notificationClicks.length = 0
  hoisted.sentToWindow.length = 0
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
    ).toThrow(SharedFolderScopeLeakError)

    // Mismatched share host must never receive another share's scoped id.
    expect(() =>
      prepareSharedHostOutboundParams('shared-bot-other_share', 'session.tabs.list', {
        worktree: `folder:${SCOPED_FOLDER_ID}`
      })
    ).toThrow(SharedFolderScopeLeakError)

    // Object keys carrying a leaked scoped id also trip.
    expect(() =>
      prepareSharedHostOutboundParams(PAIRED_ENV, 'layout.apply', {
        workspaces: { [`folder:${SCOPED_FOLDER_ID}`]: {} }
      })
    ).toThrow(SharedFolderScopeLeakError)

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
    const { setSharedHostsOwner } = await import('./requests/runtime-environment-shared-hosts')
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
      answerHere: async (_sel, _method, params) => {
        answerHereSeen.push(params)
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

  it('resolves sharedHostViewOf by shareId and preserves paired server teammate views on raw folder ids', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shared-view-test-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const store = new SharedBotHostStore(dir)
    const entry = {
      ...newSharedBotHostEntry({
        shareId: SHARE_ID,
        botId: BOT_ID,
        botName: 'Helper',
        ownerName: 'Owner'
      }),
      offer: {
        v: 1 as const,
        botId: BOT_ID,
        hostPublicKeyB64: 'pk-1',
        deviceId: 'dev-share-1',
        relay: {
          v: 1 as const,
          directorUrl: 'https://director.test',
          cellUrl: 'https://relay.test',
          assignmentEpoch: 1,
          relayHostId: 'rh-1',
          inviteToken: 'inv-1',
          e2eeFraming: 2 as const,
          inviteExpiresAt: 9e12
        }
      }
    }
    store.put(entry)
    await store.flushed()
    const registry = keptSharedHostRegistry(
      store,
      () => store.list(),
      async () => {}
    )

    const shareViewSelector = teammateViewOwner(
      personWorkspaceKey({ folderWorkspaceId: SCOPED_FOLDER_ID, botId: BOT_ID, accountId: ACCT_ID })
    )
    const pairedPersonKey = personWorkspaceKey({
      folderWorkspaceId: RAW_FOLDER_ID,
      botId: BOT_ID,
      accountId: ACCT_ID
    })
    const pairedViewSelector = teammateViewOwner(pairedPersonKey)
    bindPairedTeammateView(pairedPersonKey, PAIRED_ENV)

    expect(registry.host(shareViewSelector)?.credential.deviceId).toBe('dev-share-1')
    expect(registry.host(pairedViewSelector)).toBeNull()
    expect(parseSharedFolderWorkspaceId(SCOPED_FOLDER_ID)).toEqual({
      shareId: SHARE_ID,
      rawFolderId: RAW_FOLDER_ID
    })
  })

  it('routes main-raised notification clicks for shared agents to the share row and un-scopes mobile fanout', async () => {
    const { deliverNativeNotification } =
      await import('../notifications/native-notification-delivery')
    deliverNativeNotification(
      {
        source: 'agent-task-complete',
        surface: 'agent-session',
        worktreeId: `folder:${RAW_FOLDER_ID}`,
        workspaceExecutionHostId: `runtime:${SHARE_ENV}`,
        paneKey: chatPaneKey('sess-1')
      },
      { title: 'Done', body: 'Finished' },
      TEST_NOTIFICATION_SETTINGS
    )
    expect(hoisted.notificationClicks).toHaveLength(1)
    hoisted.notificationClicks[0]!()
    expect(hoisted.sentToWindow).toContainEqual(
      expect.objectContaining({
        channel: 'ui:focusEditorTab',
        payload: expect.objectContaining({ worktreeId: `folder:${SCOPED_FOLDER_ID}` })
      })
    )

    // Mobile fanout un-scopes back to raw `folder:<raw>`.
    const mobilePayloads: unknown[] = []
    const service = createNotificationDeliveryService({
      readNotificationSettings: () => TEST_NOTIFICATION_SETTINGS,
      findActiveWindow: () => null,
      isWindowVisible: () => false,
      setTrayAttention: vi.fn(),
      isNotificationSupported: () => false,
      dispatchMobileNotification: (payload) => {
        mobilePayloads.push(payload)
      },
      readAuthorizationStatus: async () => 'authorized',
      recordDeliveryOutcome: vi.fn(),
      deliverNative: () => ({ delivered: false, reason: 'not-supported' }),
      platform: 'linux',
      now: () => 1_700_000_000_000
    })
    service.dispatch({
      source: 'agent-task-complete',
      surface: 'agent-session',
      worktreeId: `folder:${SCOPED_FOLDER_ID}`,
      workspaceExecutionHostId: `runtime:${SHARE_ENV}`,
      executionHost: `runtime:${SHARE_ENV}`,
      structuredOrigin: {
        scope: {
          executionHostId: `runtime:${SHARE_ENV}`,
          wslDistro: null,
          workspaceId: `folder:${SCOPED_FOLDER_ID}`,
          workspaceKind: 'folder'
        },
        sessionId: 'sess-1',
        cause: { kind: 'completion', requestId: 'req-1' },
        journalCursor: { epoch: 'e1', sequence: 1 }
      }
    })
    expect(mobilePayloads).toHaveLength(1)
    expect(mobilePayloads[0]).toMatchObject({
      worktreeId: `folder:${RAW_FOLDER_ID}`,
      structuredOrigin: {
        scope: { workspaceId: `folder:${RAW_FOLDER_ID}` }
      }
    })
  })
})
