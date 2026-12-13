import { EventEmitter } from 'node:events'
import type { Session, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type {
  BrowserClientPageRendererOutcome,
  BrowserClientPageRendererRequest
} from '../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import { createBrowserClientPageRendererRequests } from '../../../../preload/renderer/browser-pages/browser-client-page-renderer-requests'
import { BrowserClientHostCommandDispatcher } from '../../client-hosts/commands/browser-client-host-command-dispatcher'
import { BrowserRouteWebContentsRegistry } from '../../routing/guest-authority/browser-route-webcontents-registry'
import { BrowserClientPageCommandExecutor } from '../execution/browser-client-page-command-executor'
import {
  createCommand,
  createHarness,
  partition
} from '../execution/browser-client-page-command-executor-test-harness'
import { BrowserClientPageRendererBridgeRegistry } from '../renderer/browser-client-page-renderer-bridge'
import { createBrowserClientPageCleanup } from './browser-client-page-cleanup'

const RENDERER_ID = 11
const OTHER_PARTITION = `persist:orca-browser-v1-${'b'.repeat(64)}`

function createFakeGuest(id: number, guestPartition: string, hostId = RENDERER_ID) {
  let destroyed = false
  const emitter = new EventEmitter()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only the WebContents members BrowserRouteWebContentsRegistry uses.
  const session = { partition: guestPartition } as unknown as Session
  const close = vi.fn()
  const guest = Object.assign(emitter, {
    id,
    session,
    hostWebContents: { id: hostId },
    getType: () => 'webview',
    getURL: () => ORCA_BROWSER_BLANK_URL,
    isDestroyed: () => destroyed,
    setWindowOpenHandler: vi.fn(),
    setWebRTCIPHandlingPolicy: vi.fn(),
    close
  })
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub satisfies the subset of WebContents read by BrowserRouteWebContentsRegistry.
    webContents: guest as unknown as WebContents,
    session,
    close,
    destroy: () => {
      if (destroyed) {
        return
      }
      destroyed = true
      emitter.emit('destroyed')
    }
  }
}

function createPairedBridge(
  onRendererRequest: (
    request: BrowserClientPageRendererRequest
  ) => BrowserClientPageRendererOutcome | Promise<BrowserClientPageRendererOutcome>,
  timeoutMs = 30
) {
  const frame = {}
  const replyListeners = new Set<
    (event: { sender: typeof endpoint; senderFrame: typeof frame }, reply: unknown) => void
  >()
  const requestListeners = new Set<(event: unknown, request: unknown) => void>()

  const endpoint = {
    id: RENDERER_ID,
    mainFrame: frame,
    isDestroyed: () => false,
    send: (_channel: string, payload: unknown) => {
      for (const listener of requestListeners) {
        listener({}, payload)
      }
    }
  }

  const preload = createBrowserClientPageRendererRequests({
    isTopFrame: () => true,
    timeoutMs: 5_000,
    ipc: {
      on: (_channel, listener) => {
        requestListeners.add(listener)
      },
      removeListener: (_channel, listener) => {
        requestListeners.delete(listener)
      },
      send: (_channel, payload) => {
        for (const listener of replyListeners) {
          listener({ sender: endpoint, senderFrame: frame }, payload)
        }
      }
    }
  })
  const unsubscribe = preload.subscribe(onRendererRequest)
  const bridges = new BrowserClientPageRendererBridgeRegistry({
    timeoutMs,
    transport: {
      onReply: (listener) => {
        replyListeners.add(listener)
      },
      offReply: (listener) => {
        replyListeners.delete(listener)
      }
    }
  })
  const renderer = bridges.attachRenderer(endpoint)
  return {
    renderer,
    dispose: () => {
      unsubscribe()
      preload.dispose()
      bridges.dispose()
    }
  }
}

function createRouteRegistry(partitionsBySession: WeakMap<Session, string>) {
  const preparedAuthority = Symbol('prepared-page-authority')
  return new BrowserRouteWebContentsRegistry({
    getPartitionForSession: (session) => partitionsBySession.get(session) ?? null,
    getPreparedPageAuthority: () => preparedAuthority,
    retirePreparedPage: () => false,
    retirePreparedPagesOwnedByRenderer: () => 0
  })
}

function createRestoreCommand(): BrowserClientHostCommandEvent {
  return createCommand('createPage', {
    command: {
      type: 'createPage',
      browserProfileId: 'profile-a',
      executionHostKey: 'execution-host-a',
      initialUrl: 'https://example.internal/restored'
    }
  })
}

function createPostRestartCloseCommand(
  killedAuthority: BrowserClientHostCommandEvent
): BrowserClientHostCommandEvent {
  return {
    ...killedAuthority,
    authorityRuntimeId: 'restarted-server',
    commandSequence: 1,
    commandId: 'close-after-restart',
    command: {
      type: 'closePage',
      targetAuthority: {
        authorityRuntimeId: killedAuthority.authorityRuntimeId,
        authorityEpoch: killedAuthority.authorityEpoch,
        browserHostClientId: killedAuthority.browserHostClientId,
        browserHostGeneration: killedAuthority.browserHostGeneration,
        pageHostGeneration: killedAuthority.pageHostGeneration
      }
    }
  }
}

describe('paired browser page cleanup after mountPage timeout', () => {
  it('clears failed cleanup on retry after server death when renderer confirms no guest exists', async () => {
    const partitions = new WeakMap<Session, string>()
    const routeWebContents = createRouteRegistry(partitions)
    let rendererBusy = true
    const paired = createPairedBridge((request) => {
      if (rendererBusy) {
        return new Promise<BrowserClientPageRendererOutcome>(() => {})
      }
      if (request.type === 'retirePage') {
        return { type: 'retired', guest: { status: 'absent' } }
      }
      return { type: 'mounted', webContentsId: 41 }
    })

    try {
      const harness = createHarness()
      const executor = new BrowserClientPageCommandExecutor({
        ...harness.dependencies,
        selectRenderer: () => paired.renderer,
        routeWebContents
      })
      const create = createRestoreCommand()
      const killedDispatcher = new BrowserClientHostCommandDispatcher({
        authority: create,
        handler: (event, signal, close) => executor.handle(event, signal, close),
        acquireInitialization: (event) => executor.acquireInitialization(event)
      })

      const createResult = await killedDispatcher.dispatch(create)
      expect(createResult).toMatchObject({
        status: 'failed',
        errorCode: 'browser_client_page_cleanup_failed'
      })
      expect(executor.snapshotPageInventory()).toMatchObject([
        { browserPageId: 'page-a', state: 'outcomeUnknown' }
      ])
      expect(harness.routeSession.release).not.toHaveBeenCalled()
      expect(harness.route.release).not.toHaveBeenCalled()

      // Remote server dies mid-restore; its lease closes while the failed cleanup stays owned.
      await killedDispatcher.close()

      // Renderer recovers and the restarted server reconciles the outcomeUnknown page.
      rendererBusy = false
      const close = createPostRestartCloseCommand(create)
      const restartedDispatcher = new BrowserClientHostCommandDispatcher({
        authority: close,
        handler: (event, signal, closeInit) => executor.handle(event, signal, closeInit),
        acquireInitialization: (event) => executor.acquireInitialization(event)
      })

      await expect(restartedDispatcher.dispatch(close)).resolves.toEqual({ status: 'completed' })
      expect(harness.routeSession.release).toHaveBeenCalledTimes(1)
      expect(harness.route.release).toHaveBeenCalledTimes(1)
      expect(executor.snapshotPageInventory()).toEqual([])

      await restartedDispatcher.close()
      await executor.close()
    } finally {
      paired.dispose()
    }
  })

  it('waits for a late-created guest reported by retirePage before releasing route and session', async () => {
    const partitions = new WeakMap<Session, string>()
    const routeWebContents = createRouteRegistry(partitions)
    const lateGuest = createFakeGuest(77, partition)
    partitions.set(lateGuest.session, partition)

    let rendererBusy = true
    const paired = createPairedBridge((request) => {
      if (rendererBusy) {
        return new Promise<BrowserClientPageRendererOutcome>(() => {})
      }
      if (request.type === 'retirePage') {
        return { type: 'retired', guest: { status: 'retiring', webContentsId: 77 } }
      }
      return { type: 'mounted', webContentsId: 77 }
    })

    try {
      const harness = createHarness()
      const executor = new BrowserClientPageCommandExecutor({
        ...harness.dependencies,
        selectRenderer: () => paired.renderer,
        routeWebContents
      })
      const create = createRestoreCommand()
      const killedDispatcher = new BrowserClientHostCommandDispatcher({
        authority: create,
        handler: (event, signal, close) => executor.handle(event, signal, close),
        acquireInitialization: (event) => executor.acquireInitialization(event)
      })

      const createResult = await killedDispatcher.dispatch(create)
      expect(createResult).toMatchObject({
        status: 'failed',
        errorCode: 'browser_client_page_cleanup_failed'
      })
      await killedDispatcher.close()

      // The renderer attached the guest after main timed out mountPage.
      expect(routeWebContents.attachGuest(lateGuest.webContents)).toBe(true)

      rendererBusy = false
      const close = createPostRestartCloseCommand(create)
      const restartedDispatcher = new BrowserClientHostCommandDispatcher({
        authority: close,
        handler: (event, signal, closeInit) => executor.handle(event, signal, closeInit),
        acquireInitialization: (event) => executor.acquireInitialization(event)
      })

      let settled = false
      const closePromise = restartedDispatcher.dispatch(close).then((result) => {
        settled = true
        return result
      })

      await vi.waitFor(() => expect(lateGuest.close).toHaveBeenCalledTimes(1))
      // Route and session must stay intact while the guest is still destroying.
      expect(settled).toBe(false)
      expect(harness.routeSession.release).not.toHaveBeenCalled()
      expect(harness.route.release).not.toHaveBeenCalled()

      lateGuest.destroy()
      await expect(closePromise).resolves.toEqual({ status: 'completed' })
      expect(harness.routeSession.release).toHaveBeenCalledTimes(1)
      expect(harness.route.release).toHaveBeenCalledTimes(1)
      expect(executor.snapshotPageInventory()).toEqual([])

      await restartedDispatcher.close()
      await executor.close()
    } finally {
      paired.dispose()
    }
  })

  it('confirms a late guest that already finished destroying before the retirePage reply arrived', async () => {
    const partitions = new WeakMap<Session, string>()
    const routeWebContents = createRouteRegistry(partitions)
    const lateGuest = createFakeGuest(88, partition)
    partitions.set(lateGuest.session, partition)
    expect(routeWebContents.attachGuest(lateGuest.webContents)).toBe(true)

    const paired = createPairedBridge((request) => {
      if (request.type === 'mountPage') {
        return new Promise<BrowserClientPageRendererOutcome>(() => {})
      }
      // Removing the webview in the renderer can destroy the guest before the IPC reply reaches main.
      lateGuest.destroy()
      return { type: 'retired', guest: { status: 'retiring', webContentsId: 88 } }
    })

    try {
      const harness = createHarness()
      const executor = new BrowserClientPageCommandExecutor({
        ...harness.dependencies,
        selectRenderer: () => paired.renderer,
        routeWebContents
      })
      const create = createRestoreCommand()
      const dispatcher = new BrowserClientHostCommandDispatcher({
        authority: create,
        handler: (event, signal, close) => executor.handle(event, signal, close),
        acquireInitialization: (event) => executor.acquireInitialization(event)
      })

      // Cleanup succeeds immediately so creation reports a command failure instead of cleanup_failed.
      const result = await dispatcher.dispatch(create)
      expect(result).toMatchObject({
        status: 'failed',
        errorCode: 'browser_client_page_command_failed'
      })
      expect(harness.routeSession.release).toHaveBeenCalledTimes(1)
      expect(harness.route.release).toHaveBeenCalledTimes(1)
      expect(executor.snapshotPageInventory()).toEqual([])

      await dispatcher.close()
      await executor.close()
    } finally {
      paired.dispose()
    }
  })

  it('stays fail-closed for legacy, unknown, foreign-partition, or sibling-page retire replies and retries cleanly', async () => {
    const partitions = new WeakMap<Session, string>()
    const routeWebContents = createRouteRegistry(partitions)
    const foreignGuest = createFakeGuest(99, OTHER_PARTITION)
    partitions.set(foreignGuest.session, OTHER_PARTITION)
    expect(routeWebContents.attachGuest(foreignGuest.webContents)).toBe(true)
    // Same partition and renderer, but registered to another client page.
    const siblingGuest = createFakeGuest(98, partition)
    partitions.set(siblingGuest.session, partition)
    expect(routeWebContents.attachGuest(siblingGuest.webContents)).toBe(true)
    expect(
      routeWebContents.registerGuest({
        partition,
        browserPageId: 'page-b',
        pageHostGeneration: 7,
        rendererWebContentsId: RENDERER_ID,
        webContentsId: 98
      })
    ).toBe(true)

    const responses: (
      | undefined
      | { status: 'unknown' }
      | { status: 'retiring'; webContentsId: number }
      | { status: 'absent' }
    )[] = [
      undefined,
      { status: 'unknown' },
      { status: 'retiring', webContentsId: 99 },
      { status: 'retiring', webContentsId: 98 },
      { status: 'absent' }
    ]
    const releaseSession = vi.fn()
    const releaseRoute = vi.fn(async () => {})
    const retirePage = vi.fn(async () => responses.shift())

    const cleanup = createBrowserClientPageCleanup(routeWebContents, {
      guestMayExist: true,
      lifecycleClaim: null,
      renderer: {
        rendererWebContentsId: RENDERER_ID,
        isCurrent: () => true,
        mountPage: async () => ({ webContentsId: 41 }),
        retirePage
      },
      rendererPages: [{ partition, browserPageId: 'page-a', pageHostGeneration: 7 }],
      routeSession: { partition, release: releaseSession },
      route: {
        key: 'execution-host-a',
        executionHostIdentity: 'execution-host-record-a',
        legacyExecutionHostIdentity: 'legacy-execution-host-record-a',
        proxyEndpoint: { host: '127.0.0.1', port: 43123 },
        viewer: 'own-computer',
        release: releaseRoute
      }
    })

    for (let attempt = 0; attempt < 4; attempt += 1) {
      await expect(cleanup()).rejects.toMatchObject({
        errors: [
          expect.objectContaining({
            message: 'Browser client page guest destruction was not observable'
          })
        ]
      })
      expect(releaseSession).not.toHaveBeenCalled()
      expect(releaseRoute).not.toHaveBeenCalled()
      expect(foreignGuest.close).not.toHaveBeenCalled()
      expect(siblingGuest.close).not.toHaveBeenCalled()
    }

    await expect(cleanup()).resolves.toBeUndefined()
    expect(retirePage).toHaveBeenCalledTimes(5)
    expect(releaseSession).toHaveBeenCalledTimes(1)
    expect(releaseRoute).toHaveBeenCalledTimes(1)
    expect(cleanup.nativeNetworkRetired()).toBe(true)
  })
})
