import type { BrowserScreencastResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { RuntimeTerminalDriverState } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { BrowserError } from '../../../browser/browser-error'
import {
  resolveBrowserDriverAfterMobileRelease,
  screencastSubscriberDrivesAsMobile,
  type BrowserScreencastSubscriber
} from './browser-screencast-driver-scope'
import type { RuntimeBrowserCommands } from '../commands/browser-commands'
import type { RpcBinarySender } from '../../rpc/transports/rpc-binary-sender'

type RuntimeBrowserScreencastControllerDeps = {
  getCommands: () => Pick<RuntimeBrowserCommands, 'browserScreencast'>
  registerSubscriptionCleanup: (
    subscriptionId: string,
    cleanup: () => void | Promise<void>,
    connectionId?: string
  ) => void
  cleanupSubscription: (subscriptionId: string) => void
  getDriver: (browserPageId: string) => RuntimeTerminalDriverState
  setDriver: (browserPageId: string, next: RuntimeTerminalDriverState) => void
  notifyRemoteViewersChanged: (browserPageId: string, hasRemoteViewers: boolean) => void
}

export class RuntimeBrowserScreencastController {
  private readonly activeByConnection = new Map<
    string,
    Omit<BrowserScreencastSubscriber, 'drivesAsMobile'> & { targetPage?: string }
  >()
  private readonly activeByPage = new Map<string, Set<BrowserScreencastSubscriber>>()
  private readonly remoteViewerPages = new Set<string>()
  private readonly pendingTeardownsByPage = new Map<string, Promise<void>>()

  constructor(private readonly deps: RuntimeBrowserScreencastControllerDeps) {}

  cancelMobilePage(browserPageId: string, emitEnd = false): void {
    for (const stream of this.activeByPage.get(browserPageId) ?? []) {
      if (stream.drivesAsMobile) {
        stream.cancel(emitEnd)
      }
    }
  }

  /** Tells the page's viewers who drives it, so they lock input while a phone does. */
  publishDriver(browserPageId: string, driver: RuntimeTerminalDriverState): void {
    for (const stream of this.activeByPage.get(browserPageId) ?? []) {
      stream.emitDriver?.(driver)
    }
  }

  getRemoteViewerPages(): string[] {
    return Array.from(this.remoteViewerPages)
  }

  private publishRemoteViewers(browserPageId: string): void {
    const watched = (this.activeByPage.get(browserPageId)?.size ?? 0) > 0
    if (this.remoteViewerPages.has(browserPageId) === watched) {
      return
    }
    if (watched) {
      this.remoteViewerPages.add(browserPageId)
    } else {
      this.remoteViewerPages.delete(browserPageId)
    }
    this.deps.notifyRemoteViewersChanged(browserPageId, watched)
  }

  async start(
    params: Parameters<RuntimeBrowserCommands['browserScreencast']>[0],
    options: {
      connectionId?: string
      pairedDeviceId?: string
      clientKind?: 'mobile' | 'runtime'
      sendBinary?: RpcBinarySender
      registerBinaryMessageHandler?: (handler: (bytes: Uint8Array) => void) => () => void
      signal?: AbortSignal
      emit: (result: BrowserScreencastResult) => void
    }
  ): Promise<void> {
    if (!options.sendBinary) {
      throw new BrowserError(
        'browser_error',
        'Browser screencast requires a binary streaming transport.'
      )
    }

    const connectionKey = options.connectionId ?? 'local'
    const drivesAsMobile = screencastSubscriberDrivesAsMobile(options.clientKind)
    let existingStream = this.activeByConnection.get(connectionKey)
    while (existingStream) {
      const switchingPages =
        typeof params.page === 'string' &&
        typeof existingStream.targetPage === 'string' &&
        params.page !== existingStream.targetPage
      existingStream.cancel()
      if (switchingPages) {
        // Switching to a different browser tab: don't block the new tab's first frame on the old tab's CDP teardown,
        // but track the teardown by page so an immediate switch back waits for it.
        const retiringPage = existingStream.targetPage!
        const retiringDone = existingStream.done
        this.pendingTeardownsByPage.set(retiringPage, retiringDone)
        void retiringDone.finally(() => {
          if (this.pendingTeardownsByPage.get(retiringPage) === retiringDone) {
            this.pendingTeardownsByPage.delete(retiringPage)
          }
        })
        this.activeByConnection.delete(connectionKey)
        break
      }
      await existingStream.done
      existingStream = this.activeByConnection.get(connectionKey)
    }
    if (typeof params.page === 'string') {
      const pendingSamePage = this.pendingTeardownsByPage.get(params.page)
      if (pendingSamePage) {
        await pendingSamePage
      }
    }
    if (options.signal?.aborted) {
      throw new BrowserError('browser_error', 'Browser screencast was cancelled.')
    }

    let screencast: Awaited<ReturnType<RuntimeBrowserCommands['browserScreencast']>> | null = null
    let registeredSubscriptionId: string | null = null
    let activeBrowserPageId: string | null = null
    let activePageStream: BrowserScreencastSubscriber | null = null
    let ended = false
    let cancelledBeforeStart = false
    let readyEmitted = false
    let resolveActiveDone!: () => void
    const activeDone = new Promise<void>((resolve) => {
      resolveActiveDone = resolve
    })
    const end = (emitEnd: boolean): void => {
      if (ended) {
        return
      }
      ended = true
      screencast?.session.stop()
      if (emitEnd && screencast) {
        options.emit({ type: 'end', subscriptionId: screencast.subscriptionId })
      }
    }
    const cancel = (emitEnd = false): void => {
      if (!screencast) {
        cancelledBeforeStart = true
        return
      }
      end(emitEnd)
    }
    const abortScreencast = (): void => cancel()
    const sendBinaryAfterReady: RpcBinarySender = (bytes, sendOptions) => {
      if (!readyEmitted) {
        return false
      }
      return options.sendBinary?.(bytes, sendOptions)
    }

    // Why: rotation can happen before ready, so replacements are connection-scoped immediately.
    this.activeByConnection.set(connectionKey, {
      cancel,
      done: activeDone,
      connectionKey,
      targetPage: params.page
    })
    options.signal?.addEventListener('abort', abortScreencast, { once: true })
    try {
      screencast = await this.deps.getCommands().browserScreencast(params, {
        sendBinary: sendBinaryAfterReady,
        registerBinaryMessageHandler: options.registerBinaryMessageHandler,
        emit: options.emit,
        pairedDeviceId: options.pairedDeviceId
      })
      if (cancelledBeforeStart || options.signal?.aborted) {
        end(false)
        await screencast.session.done
        return
      }
      activeBrowserPageId = screencast.ready.browserPageId
      activePageStream = { cancel, done: activeDone, connectionKey, drivesAsMobile }
      const pageStreams =
        this.activeByPage.get(activeBrowserPageId) ?? new Set<BrowserScreencastSubscriber>()
      pageStreams.add(activePageStream)
      this.activeByPage.set(activeBrowserPageId, pageStreams)
      this.publishRemoteViewers(activeBrowserPageId)
      if (drivesAsMobile) {
        this.deps.setDriver(activeBrowserPageId, { kind: 'mobile', clientId: connectionKey })
      }
      this.deps.registerSubscriptionCleanup(
        screencast.subscriptionId,
        () => end(true),
        options.connectionId
      )
      registeredSubscriptionId = screencast.subscriptionId
      options.emit(screencast.ready)
      readyEmitted = true
      if (params.driverEvents === 1) {
        const browserPageId = activeBrowserPageId
        activePageStream.emitDriver = (driver) =>
          options.emit({ type: 'driver', browserPageId, driver })
        activePageStream.emitDriver(this.deps.getDriver(browserPageId))
      }
      screencast.flushPendingFrame()
      screencast.startViewerEvents()
      await screencast.session.done
      end(true)
      this.deps.cleanupSubscription(screencast.subscriptionId)
    } finally {
      options.signal?.removeEventListener('abort', abortScreencast)
      if (!ended) {
        end(false)
      }
      if (registeredSubscriptionId) {
        this.deps.cleanupSubscription(registeredSubscriptionId)
      }
      const active = this.activeByConnection.get(connectionKey)
      if (active?.done === activeDone) {
        this.activeByConnection.delete(connectionKey)
      }
      if (activeBrowserPageId) {
        const pageStreams = this.activeByPage.get(activeBrowserPageId)
        if (activePageStream && pageStreams) {
          pageStreams.delete(activePageStream)
          if (pageStreams.size === 0) {
            this.activeByPage.delete(activeBrowserPageId)
          }
        }
        this.publishRemoteViewers(activeBrowserPageId)
        const driver = this.deps.getDriver(activeBrowserPageId)
        if (driver.kind === 'mobile' && driver.clientId === connectionKey) {
          this.deps.setDriver(
            activeBrowserPageId,
            resolveBrowserDriverAfterMobileRelease(pageStreams ?? [])
          )
        }
      }
      resolveActiveDone()
    }
  }
}
