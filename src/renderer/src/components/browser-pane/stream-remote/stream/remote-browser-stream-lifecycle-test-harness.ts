import { vi } from 'vitest'
import { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'
import type { RemoteBrowserPageHandle, RemoteBrowserRpcCall } from '../remote-browser-page-session'
import type { RemoteBrowserScreencastSubscribe } from './remote-browser-screencast-subscription'
import type { RemoteBrowserViewportSize } from './remote-browser-stream-tokens'
import type { RemoteBrowserStreamLifecycleDeps } from './remote-browser-stream-lifecycle-deps'
import {
  createGate,
  rpcError,
  type DialogAsk,
  type FakeScreencastStream,
  type Gate
} from './remote-browser-stream-lifecycle-test-support'
import {
  canReconnectRemoteBrowserStream,
  isRemoteBrowserStreamBusy,
  remoteBrowserStreamNotice,
  type RemoteBrowserStreamStatus
} from './remote-browser-stream-status'

export { rpcError, type Gate } from './remote-browser-stream-lifecycle-test-support'

/** `transport` replaces the fake host calls, e.g. with a real dispatcher; the fakes stay the default. */
export function createHarness(
  transport: Partial<
    Pick<RemoteBrowserStreamLifecycleDeps, 'callRpc' | 'subscribeScreencast' | 'supportsScreencast'>
  > = {}
) {
  const identity = {
    mounted: true,
    active: true,
    tabId: 'tab-1',
    environmentId: 'env-1' as string | null,
    pageExists: true
  }
  const statusLog: RemoteBrowserStreamStatus[] = []
  const appliedTitles: string[] = []
  const closedPages: (string | null)[] = []
  const streams: FakeScreencastStream[] = []
  const rpcLog: string[] = []
  const syncViewportLog: string[] = []
  const rpcParams = new Map<string, unknown>()
  const dialogAsks: DialogAsk[] = []

  let capabilities: string[] = ['browser.screencast.v1']
  let storedHandle: RemoteBrowserPageHandle | null = null
  let viewportSize: RemoteBrowserViewportSize | null = { width: 800, height: 600 }
  let trySendBinaryResult = true
  let statusGate: Gate | null = null
  let viewportGate: Gate | null = null
  let tabShowGate: Gate | null = null
  let subscribeGate: Gate | null = null
  let dialogAnswerGate: Gate | null = null
  let persistentSubscribeError: unknown = null
  const subscribeErrorQueue: unknown[] = []
  let subscribeAttempts = 0
  let closeBeforeNextSubscribeRejects = false

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake answers each method with the reply shape its caller reads.
  const callRpc = (async (_target: unknown, method: string, params?: { page?: string }) => {
    rpcLog.push(method)
    rpcParams.set(method, params)
    if (method === 'status.get') {
      if (statusGate) {
        const gate = statusGate
        statusGate = null
        await gate.wait
      }
      return { capabilities }
    }
    if (method === 'browser.tabShow') {
      if (tabShowGate) {
        const gate = tabShowGate
        tabShowGate = null
        await gate.wait
      }
      // The host holds only pages it created or the pane was handed; the row id is not one.
      if (params?.page === identity.tabId) {
        throw rpcError('browser_tab_not_found', 'Browser page was not found')
      }
      return { tab: { url: 'https://example.test/', title: 'Example' } }
    }
    if (
      (method === 'browser.dialogAccept' || method === 'browser.dialogDismiss') &&
      dialogAnswerGate
    ) {
      const gate = dialogAnswerGate
      dialogAnswerGate = null
      await gate.wait
    }
    if (method === 'browser.tabCreate') {
      return { browserPageId: 'page-1' }
    }
    return {}
  }) as unknown as RemoteBrowserRpcCall

  const subscribeScreencast: RemoteBrowserScreencastSubscribe = async (args, callbacks) => {
    subscribeAttempts += 1
    if (subscribeGate) {
      const gate = subscribeGate
      subscribeGate = null
      await gate.wait
    }
    // Model stale pairing: the host closes the subscription before rejecting the request.
    if (closeBeforeNextSubscribeRejects) {
      closeBeforeNextSubscribeRejects = false
      callbacks.onClose?.()
      throw rpcError(
        'runtime_unavailable',
        'Runtime environment pairing changed; refresh and try again'
      )
    }
    const error = subscribeErrorQueue.shift() ?? persistentSubscribeError
    if (error) {
      throw error
    }
    const params = args.params as {
      page: string
      viewportWidth?: number
    }
    const respond = (result: unknown): void => {
      callbacks.onResponse({ id: 'sub-1', ok: true, result, _meta: { runtimeId: 'runtime-1' } })
    }
    const stream: FakeScreencastStream = {
      pageId: params.page,
      params: args.params,
      viewportWidth: params.viewportWidth,
      unsubscribeCount: 0,
      sentBinary: [],
      emitReady: (extra) =>
        respond({
          type: 'ready',
          subscriptionId: 'sub-1',
          browserPageId: params.page,
          format: 'jpeg',
          tab: { url: 'https://example.test/', title: 'Example' },
          ...extra
        }),
      emitFrame: (bytes) => callbacks.onBinary?.(bytes),
      emitViewportUpdated: (viewport) => respond({ type: 'viewportUpdated', ...viewport }),
      emitViewportUpdateFailed: (message, requestId) =>
        respond({
          type: 'viewportUpdateFailed',
          message,
          ...(requestId !== undefined ? { requestId } : {})
        }),
      emitEnd: () => respond({ type: 'end', subscriptionId: 'sub-1' }),
      emitStreamError: (message) => respond({ type: 'error', message }),
      emitMalformedSuccess: () => respond(null),
      emitResponseFailure: (code, message) =>
        callbacks.onResponse({
          id: 'sub-1',
          ok: false,
          error: { code, message },
          _meta: { runtimeId: 'runtime-1' }
        }),
      emitTransportError: (code, message) => callbacks.onError?.({ code, message }),
      emitClose: () => callbacks.onClose?.(),
      emitDialog: (dialogType, message) => respond({ type: 'dialog', dialogType, message }),
      emitDialogClosed: () => respond({ type: 'dialogClosed' })
    }
    streams.push(stream)
    return {
      unsubscribe: () => {
        stream.unsubscribeCount += 1
      },
      sendBinary: (bytes) => {
        stream.sentBinary.push(bytes)
      },
      trySendBinary: (bytes) => {
        stream.sentBinary.push(bytes)
        return Promise.resolve(trySendBinaryResult)
      }
    }
  }

  const lifecycle = new RemoteBrowserStreamLifecycle({
    identity: {
      isMounted: () => identity.mounted,
      isActive: () => identity.active,
      getTabId: () => identity.tabId,
      getEnvironmentId: () => identity.environmentId,
      browserPageExists: () => identity.pageExists
    },
    callRpc: transport.callRpc ?? callRpc,
    subscribeScreencast: transport.subscribeScreencast ?? subscribeScreencast,
    supportsScreencast: transport.supportsScreencast,
    getWorktreeSelector: () => 'worktree:wt-1',
    readCurrentObservation: () => [],
    getCurrentUrl: () => 'https://example.test/',
    readStoredHandle: () => storedHandle,
    writeStoredHandle: (handle) => {
      storedHandle = handle
    },
    removeStoredHandle: () => {
      storedHandle = null
    },
    applyTabInfo: (tab) => appliedTitles.push(tab.title ?? ''),
    closeMissingRemotePage: (remotePageId) => closedPages.push(remotePageId),
    waitForViewportSize: async () => {
      if (viewportGate) {
        const gate = viewportGate
        viewportGate = null
        await gate.wait
      }
      return viewportSize
    },
    readViewportSize: () => viewportSize,
    syncViewport: async (pageId) => {
      syncViewportLog.push(pageId)
    },
    askJavaScriptDialog: (dialog, signal) =>
      new Promise((answer) => dialogAsks.push({ dialog, signal, answer })),
    askPagePrompt: () => new Promise(() => {}),
    openExternalAppLink: async () => false,
    reportPagePromptFailed: () => {},
    pickFiles: async () => [],
    stageFilesOnHost: async () => [],
    reportFilesNotDelivered: () => {},
    getDeviceScaleFactor: () => 1,
    setStatus: (status) => statusLog.push(status),
    clearFrame: () => {},
    handleFrameBytes: () => {},
    viewerEvents: { onPointer: () => {}, onAgentCursor: () => {}, onDriver: () => {} }
  })

  return {
    lifecycle,
    identity,
    statusLog,
    appliedTitles,
    closedPages,
    streams,
    rpcLog,
    syncViewportLog,
    dialogAsks,
    rpcParams: (method: string): unknown => rpcParams.get(method),
    get storedHandle(): RemoteBrowserPageHandle | null {
      return storedHandle
    },
    seedStoredHandle: (handle: RemoteBrowserPageHandle | null) => {
      storedHandle = handle
    },
    get subscribeAttempts(): number {
      return subscribeAttempts
    },
    get errorLog(): (string | null)[] {
      return statusLog.map((status) => remoteBrowserStreamNotice(status))
    },
    get busyLog(): boolean[] {
      return statusLog.map(isRemoteBrowserStreamBusy)
    },
    get reconnectOffered(): boolean {
      const status = statusLog.at(-1)
      return status ? canReconnectRemoteBrowserStream(status) : false
    },
    get currentStatusKind(): string | null {
      return statusLog.at(-1)?.kind ?? null
    },
    get currentError(): string | null {
      const status = statusLog.at(-1)
      return status ? remoteBrowserStreamNotice(status) : null
    },
    setCapabilities: (next: string[]) => {
      capabilities = next
    },
    setViewportSize: (next: RemoteBrowserViewportSize | null) => {
      viewportSize = next
    },
    setTrySendBinaryResult: (next: boolean) => {
      trySendBinaryResult = next
    },
    queueSubscribeError: (error: unknown) => {
      subscribeErrorQueue.push(error)
    },
    failEverySubscribe: (error: unknown) => {
      persistentSubscribeError = error
    },
    closeThenRejectNextSubscribe: () => {
      closeBeforeNextSubscribeRejects = true
    },
    holdNextViewportSize: (): Gate => {
      const gate = createGate()
      viewportGate = gate
      return gate
    },
    holdNextStatusGet: (): Gate => {
      const gate = createGate()
      statusGate = gate
      return gate
    },
    holdNextTabShow: (): Gate => {
      const gate = createGate()
      tabShowGate = gate
      return gate
    },
    holdNextDialogAnswer: (): Gate => {
      const gate = createGate()
      dialogAnswerGate = gate
      return gate
    },
    holdNextSubscribe: (): Gate => {
      const gate = createGate()
      subscribeGate = gate
      return gate
    }
  }
}

export type Harness = ReturnType<typeof createHarness>

export async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

export async function openStreamAndConfirmReady(harness: Harness): Promise<() => void> {
  const close = harness.lifecycle.open()
  await settle()
  harness.streams[0].emitReady()
  await settle()
  return close
}
