import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
import type { NotificationSettings } from '../../../shared/notifications/notification-settings-types'
import { keptSharedHostRegistry } from '../../bots/shared-with-me/shared-bot-host-key'
import {
  newSharedBotHostEntry,
  SharedBotHostStore
} from '../../bots/shared-with-me/shared-bot-host-store'
import { createNotificationDeliveryService } from '../../notifications/notification-delivery-service'
import { setWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { subscribePreparedRemoteRuntimeTransport } from './shared-host-folder-scope'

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
  windowsAgentPopups: false,
  windowsAgentPopupDisplay: 'window',
  windowsAgentPopupPosition: 'bottom-right',
  dockUnreadBadge: true
}

const hoisted = vi.hoisted(() => {
  const notificationClicks: (() => void)[] = []
  const sentToWindow: { channel: string; payload: unknown }[] = []
  return { notificationClicks, sentToWindow }
})

vi.mock('electron', () => ({
  app: { focus: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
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

vi.mock('../../../shared/remote-runtime/requests/remote-runtime-subscription-transport', () => ({
  subscribeRemoteRuntimeTransport: vi.fn(async () => ({
    requestId: 'sub-default',
    sendBinary: () => true,
    close: () => {}
  }))
}))

const SHARE_ID = 'share_surf_1'
const SHARE_ENV = `shared-bot-${SHARE_ID}`
const PAIRED_ENV = 'env-paired-surf-1'
const RAW_FOLDER_ID = '7a8b9c0d-2222-4222-8333-444455556666'
const SCOPED_FOLDER_ID = sharedFolderWorkspaceId(SHARE_ID, RAW_FOLDER_ID)
const BOT_ID = 'bot-release-surf-1'
const ACCT_ID = 'acct-teammate-surf-1'

const cleanups: (() => void)[] = []

afterEach(() => {
  clearPairedTeammateViews()
  hoisted.notificationClicks.length = 0
  hoisted.sentToWindow.length = 0
  for (const fn of cleanups.splice(0).toReversed()) {
    fn()
  }
})

describe('shared-host folder scope surfaces (views, notifications, browser streams)', () => {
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
    const entryTwo = {
      ...newSharedBotHostEntry({
        shareId: 'share_surf_2',
        botId: BOT_ID,
        botName: 'Helper',
        ownerName: 'Owner Two'
      }),
      offer: { ...entry.offer, deviceId: 'dev-share-2' }
    }
    store.put(entry)
    store.put(entryTwo)
    await store.flushed()
    const registry = keptSharedHostRegistry(
      store,
      () => store.list(),
      async () => {}
    )

    const shareViewSelector = teammateViewOwner(
      personWorkspaceKey({ folderWorkspaceId: SCOPED_FOLDER_ID, botId: BOT_ID, accountId: ACCT_ID })
    )
    const shareTwoViewSelector = teammateViewOwner(
      personWorkspaceKey({
        folderWorkspaceId: sharedFolderWorkspaceId('share_surf_2', RAW_FOLDER_ID),
        botId: BOT_ID,
        accountId: ACCT_ID
      })
    )
    const pairedPersonKey = personWorkspaceKey({
      folderWorkspaceId: RAW_FOLDER_ID,
      botId: BOT_ID,
      accountId: ACCT_ID
    })
    bindPairedTeammateView(pairedPersonKey, PAIRED_ENV)

    expect(registry.host(shareViewSelector)?.credential.deviceId).toBe('dev-share-1')
    expect(registry.host(shareTwoViewSelector)?.credential.deviceId).toBe('dev-share-2')
    expect(registry.host(teammateViewOwner(pairedPersonKey))).toBeNull()
    expect(parseSharedFolderWorkspaceId(SCOPED_FOLDER_ID)).toEqual({
      shareId: SHARE_ID,
      rawFolderId: RAW_FOLDER_ID
    })
  })

  it('routes main-raised notification clicks for shared agents to the share row and un-scopes mobile fanout', async () => {
    const fakeWebContents = Object.assign(new EventEmitter(), {
      id: 1,
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => {
        hoisted.sentToWindow.push({ channel, payload })
      }
    })
    const fakeWindow = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isFocused: () => false,
      webContents: fakeWebContents
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: app-window-registry and selectWorkspace read only EventEmitter methods, isDestroyed/isFocused, and webContents.id/isDestroyed/send.
    registerAppWindow(fakeWindow as unknown as BrowserWindow, { kind: 'main', restore: 'own' })
    setWindowOwnershipReader({
      ownerOf: () => MAIN_WINDOW_KEY,
      claimsSnapshot: () => ({ claims: [], ownerByWorkspace: {}, revision: 0 })
    })
    cleanups.push(() => {
      setWindowOwnershipReader(null)
      resetAppWindowRegistryForTests()
    })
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
    await vi.waitFor(() => {
      expect(hoisted.sentToWindow).toContainEqual(
        expect.objectContaining({
          channel: 'ui:focusEditorTab',
          payload: expect.objectContaining({ worktreeId: `folder:${SCOPED_FOLDER_ID}` })
        })
      )
    })

    const mobilePayloads: unknown[] = []
    const service = createNotificationDeliveryService({
      readNotificationSettings: () => TEST_NOTIFICATION_SETTINGS,
      findActiveWindow: () => null,
      isWindowVisible: () => false,
      isAppFocused: () => false,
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
      structuredOrigin: { scope: { workspaceId: `folder:${RAW_FOLDER_ID}` } }
    })
  })

  it('routes raw browser stream subscriptions and follow-up sendRequests through the un-scope and leak seam', async () => {
    const sentRequests: { method: string; params: unknown }[] = []
    const transportMod =
      await import('../../../shared/remote-runtime/requests/remote-runtime-subscription-transport')
    const subscribeMock = vi.mocked(transportMod.subscribeRemoteRuntimeTransport)
    subscribeMock.mockImplementationOnce(async (_conn, method, params) => ({
      requestId: 'sub-1',
      sendBinary: () => true,
      close: () => {},
      sendRequest: async (reqMethod, reqParams) => {
        sentRequests.push({ method: reqMethod, params: reqParams })
        return { id: 'req', ok: true, result: { method, params }, _meta: { runtimeId: 'rt-1' } }
      }
    }))

    const connection = {
      endpoint: 'ws://127.0.0.1:1',
      hostPublicKeyB64: 'pk-1',
      credential: { kind: 'token' as const, deviceToken: 'tok-1' }
    }
    const sub = await subscribePreparedRemoteRuntimeTransport(
      SHARE_ENV,
      connection,
      'browser.clientHost.attach',
      { pageInventory: [{ browserPageId: 'p1', workspaceId: `folder:${SCOPED_FOLDER_ID}` }] },
      5_000,
      { onResponse: () => {}, onError: () => {}, onClose: () => {} }
    )
    expect(subscribeMock).toHaveBeenLastCalledWith(
      connection,
      'browser.clientHost.attach',
      { pageInventory: [{ browserPageId: 'p1', workspaceId: `folder:${RAW_FOLDER_ID}` }] },
      5_000,
      expect.any(Object),
      undefined
    )
    await sub.sendRequest?.(
      'browser.clientPage.metadata',
      { worktreeId: `folder:${SCOPED_FOLDER_ID}` },
      5_000
    )
    expect(sentRequests).toEqual([
      { method: 'browser.clientPage.metadata', params: { worktreeId: `folder:${RAW_FOLDER_ID}` } }
    ])

    await expect(
      subscribePreparedRemoteRuntimeTransport(
        PAIRED_ENV,
        connection,
        'network.browserTunnel',
        { workspaceId: `folder:${SCOPED_FOLDER_ID}` },
        5_000,
        { onResponse: () => {}, onError: () => {}, onClose: () => {} }
      )
    ).rejects.toThrow(/Refused outgoing scoped folder id/)

    const { PairedRuntimeBrowserNetworkTransport } =
      await import('../../browser/network/execution-routes/paired-runtime-browser-network-transport')
    const tunnelTransport = new PairedRuntimeBrowserNetworkTransport({
      environmentId: PAIRED_ENV,
      connection,
      attach: {
        method: 'network.browserTunnel',
        params: { workspaceId: `folder:${SCOPED_FOLDER_ID}` },
        clientCapabilities: []
      },
      timeoutMs: 5_000,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: outbound memory stub is unused when attach trips before reserving.
      outboundMemory: { release: () => {}, tryReserve: () => true } as never,
      minimumTunnelGeneration: 0,
      onReady: () => {},
      onFailure: () => {}
    })
    await expect(tunnelTransport.start()).rejects.toThrow(/Refused outgoing scoped folder id/)

    let leaseAttachParams: unknown = null
    subscribeMock.mockImplementationOnce(async (_conn, _method, params, _timeout, callbacks) => {
      leaseAttachParams = params
      const handle = {
        requestId: 'sub-lease-1',
        sendBinary: () => true,
        close: () => {},
        sendRequest: async (reqMethod: string, reqParams: unknown) => {
          sentRequests.push({ method: reqMethod, params: reqParams })
          return { id: 'req', ok: true as const, result: {}, _meta: { runtimeId: 'rt-1' } }
        }
      }
      setTimeout(
        () =>
          callbacks.onResponse({
            id: 'ready',
            ok: true,
            result: {
              type: 'ready',
              authorityEpoch: 'ep-1',
              browserHostGeneration: 1,
              pageCommandProtocolVersion: 1,
              pageInventoryProtocolVersion: 1
            },
            _meta: { runtimeId: 'rt-1' }
          }),
        0
      )
      return handle
    })
    const { PairedRuntimeBrowserHostLeaseConnection } =
      await import('../../browser/client-hosts/leases/paired-runtime-browser-host-lease-connection')
    const leaseConn = new PairedRuntimeBrowserHostLeaseConnection({
      lease: {
        environmentId: SHARE_ENV,
        connection,
        authorityRuntimeId: 'rt-1',
        browserHostClientId: 'client-1',
        hostCapabilities: ['webview'],
        pageCommandProtocolVersion: 1,
        pageInventoryProtocolVersion: 1,
        getPageInventory: () => [
          {
            authorityRuntimeId: 'rt-1',
            authorityEpoch: 'ep-1',
            browserHostClientId: 'client-1',
            browserHostGeneration: 1,
            browserPageId: 'page-1',
            pageHostGeneration: 1,
            browserProfileId: 'prof-1',
            executionHostKey: 'native:rt-1',
            state: 'active',
            workspaceId: `folder:${SCOPED_FOLDER_ID}`
          }
        ],
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: command handler is unused in attach/sendRequest seam test.
        onPageCommand: () => ({ ok: true as const, value: null }) as never
      },
      reconnect: false,
      timeoutMs: 5_000,
      expectedAuthority: null,
      onReady: () => {},
      onCommand: () => {},
      onFailure: () => {},
      onCleanupError: () => {}
    })
    await leaseConn.start()
    expect(leaseAttachParams).toMatchObject({
      pageInventory: [expect.objectContaining({ workspaceId: `folder:${RAW_FOLDER_ID}` })]
    })
    await leaseConn.sendRequest?.(
      'browser.clientPage.metadata',
      { worktreeId: `folder:${SCOPED_FOLDER_ID}` },
      5_000
    )
    expect(sentRequests.at(-1)).toEqual({
      method: 'browser.clientPage.metadata',
      params: { worktreeId: `folder:${RAW_FOLDER_ID}` }
    })
    leaseConn.close(new Error('done'))
  })
})
