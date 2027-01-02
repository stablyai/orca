import { BrowserClientHostPlacementPreparationRequest } from '#shared/browser/client-hosting/browser-client-host-placement'
import { toBrowserClientHostPrepareIpcError } from '#shared/browser/client-hosting/browser-client-host-prepare-error-code'
import { isTeammateViewSelector } from '../bots/team-share/teammate-view-caller'
import { prepareTeammateViewBrowserPlacement } from '../runtime/environments/teammate-view/teammate-view-browser-host'
import {
  prepareRuntimeEnvironmentBrowserPlacement,
  type PlacementHost
} from '../runtime/environments/browser-hosting/prepare-browser-placement'
import { registerBackendWslHosts } from './backend-wsl-ipc-registration'
import { BackendServerPreview } from './backend-server-preview'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { backendWindowKeys } from './backend-window-host'
import { serverSubscriptionControls } from '../ipc/runtime-environments/subscriptions/runtime-environment-binary-payload'
import type { BackendDocumentDirect } from './backend-document-peers'
import type { BackendDocumentSenderLifecycle } from './backend-document-sender-lifecycle'
import { BackendDocumentDelivery, serverStreamEndpoint } from './backend-document-delivery'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'
import { SSH_TERMINAL_INPUT, SSH_TERMINAL_OUTPUT } from '#shared/backend/backend-ssh-ipc-channels'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  openServerSubscription,
  serverSubscriptionDependencies
} from '../ipc/runtime-environments/subscriptions/runtime-environment-subscription-handlers'
import { BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL } from '#shared/backend/backend-control-lane'
import { setDesktopAppProcessCheck } from '../browser/network/tunnels/remote-browser-socks-client-owner'
import { hasLiveFullWindowOrFallback } from '../host/full-window-broadcast-port'
import { quitTeardownStartGate } from '../host/quit-teardown-start-gate'
import { retryConnectionsNow } from '../ipc/runtime-environments/connectivity/runtime-environment-retry'
import { setNodeDistMirrorSettingReader } from '../node-runtime/node-dist-mirror-setting'
import { stopOrcadAutomationScheduler } from '../orcad/host-runtime/orcad-automations'
import { installDesktopServerLayouts } from '../startup/runtime-startup/desktop-server-layouts'
import {
  invalidateRuntimeEnvironmentTransport,
  startSavedRuntimeEnvironments
} from '../runtime/environments/saved-runtime-environments'
import { setRemovedServerStorageRetirement } from '../runtime/environments/catalog/runtime-environment-removal-cleanup'
import { registerSavedServerCalls } from '../ipc/runtime-environments/connectivity/runtime-environment-connectivity-handlers'
import { resolveBackendSenderWindow } from './backend-core-ipc-host'
import { RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL } from '#shared/remote-runtime/host-catalog/runtime-environment-catalog-channel'
import { onSystemResume } from '../power/system-power-lifecycle'
import {
  connectionManager,
  registerSshShutdownHandler,
  runRegisteredSshShutdown
} from '../ssh/application/ssh-application-context'
import { setSshDesktopHost } from '../ssh/application/ssh-desktop-host'
import type { RegisterBackendIpcRowsOptions } from './backend-ipc-rows'
import { sendBackendHostPush } from './backend-window-broadcast'

type BackendSshOptions = Pick<
  RegisterBackendIpcRowsOptions,
  'runtime' | 'store' | 'registerCleanup' | 'userDataPath' | 'coreIpcHost' | 'hostSend' | 'callHost'
> & {
  installBridge: () => () => void
  placementHost: PlacementHost
  pages: BackendDocumentSenderLifecycle
  onLaunchHoldsReady: () => void
  abortSignal: AbortSignal
  awaitAfterProfileSave: (pending: Promise<void>) => void
}

export async function startBackendSsh(options: BackendSshOptions): Promise<void> {
  try {
    await initializeBackendSsh(options)
  } catch (error) {
    if (options.abortSignal.aborted) {
      throw error
    }
    console.warn('[startup] SSH initialization failed:', error)
  }
}

async function initializeBackendSsh(options: BackendSshOptions): Promise<void> {
  const {
    runtime,
    store,
    coreIpcHost: { registrar },
    hostSend,
    callHost,
    abortSignal,
    awaitAfterProfileSave
  } = options
  abortSignal.throwIfAborted()
  const hasDocument = () => hasLiveFullWindowOrFallback(null)
  let stopResume: (() => void) | undefined
  if (process.platform === 'win32') {
    setDesktopAppProcessCheck(
      async (pid) => (await callHost({ op: 'isOwnAppProcess', pid })) === true
    )
    abortSignal.addEventListener('abort', () => setDesktopAppProcessCheck(null), { once: true })
  }
  setNodeDistMirrorSettingReader(() => store.getSettings().nodeDistMirrorUrl)
  installDesktopServerLayouts(
    runtime,
    store,
    options.userDataPath,
    options.registerCleanup,
    () => backendWindowKeys(runtime),
    (environmentId, frozen) => {
      void hostSend(null, 'session:pure-client-frozen-changed', [{ environmentId, frozen }])
    }
  )
  setSshDesktopHost({
    hasDocument,
    publish(channel, payload) {
      if (!hasDocument()) {
        return false
      }
      if (process.parentPort && SSH_TERMINAL_OUTPUT.some((c) => c === channel)) {
        options.pages.broadcast(channel, [payload])
        return true
      }
      void sendBackendHostPush(hostSend, null, channel, [payload])
      return true
    },
    loadRuntimeTransports: async () => ({
      invalidateRuntimeEnvironmentTransport
    }),
    reposChanged: () => runtime.parts.events.notifyReposChanged(),
    onHostResume(listener) {
      const unsubscribe = onSystemResume(listener)
      registrar.on(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL, listener)
      stopResume = () => {
        unsubscribe()
        registrar.removeListener?.(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL, listener)
      }
      return stopResume
    },
    async clearTargetBrowserStorage(targetId) {
      await callHost({ op: 'clearSshBrowserStorage', targetId })
    }
  })
  abortSignal.addEventListener(
    'abort',
    () => {
      quitTeardownStartGate.start()
      stopOrcadAutomationScheduler()
      stopResume?.()
      awaitAfterProfileSave(runRegisteredSshShutdown().then(() => {}))
    },
    { once: true }
  )
  const [
    { registerSshBrowseHandler },
    { installSshBridgeBeforeReady, registerSshTerminalHandlers },
    { submitCredential },
    { beginSshShutdown },
    { startSshApplication }
  ] = await Promise.all([
    import('../ipc/ssh/ssh-browse'),
    import('../ipc/ssh/ssh-connect-flow'),
    import('../ipc/ssh/ssh-passphrase'),
    import('../ipc/ssh/ssh-shutdown-drain'),
    import('../ssh/application/ssh-application')
  ])
  registerSshShutdownHandler(beginSshShutdown)
  registrar.handle(
    'ssh:submitCredential',
    (_event, args: { requestId: string; value: string | null }) => submitCredential(args)
  )
  const started = startSshApplication({
    onLaunchHoldsReady: options.onLaunchHoldsReady,
    store,
    runtime,
    register: (channel, operation) =>
      registrar.handle(channel, (_event, args: unknown) => operation(args)),
    beforeReady: () => installSshBridgeBeforeReady(store, runtime)
  })
  registerSshBrowseHandler(registrar, () => connectionManager)
  registerSshTerminalHandlers(
    registrar,
    runtime,
    process.parentPort ? (id) => options.pages.fullDelivery(id) : undefined
  )
  registrar.handle('runtimeEnvironments:retryConnectionsNow', retryConnectionsNow)
  registrar.handle(
    'runtimeEnvironments:prepareBrowserClientHostPlacement',
    async (event, input: unknown) => {
      try {
        const args = {
          ...BrowserClientHostPlacementPreparationRequest.parse(input),
          enabled: store.getSettings().browserClientHostedRemoteEnabled !== false
        }
        return await (isTeammateViewSelector(args.selector)
          ? prepareTeammateViewBrowserPlacement(
              args,
              resolveBackendSenderWindow(event.sender) !== null,
              options.placementHost
            )
          : prepareRuntimeEnvironmentBrowserPlacement(
              options.userDataPath,
              args,
              async () => options.placementHost
            ))
      } catch (error) {
        throw toBrowserClientHostPrepareIpcError(error)
      }
    }
  )
  setRemovedServerStorageRetirement((environmentId, retiring) => {
    void retiring
      .catch(() => {})
      .then(() => callHost({ op: 'clearServerStorage', environmentId }))
      .catch(() => {
        console.warn('[runtime-environments] browser partition storage clear failed')
      })
  })
  registerSavedServerCalls(
    store,
    {
      ipc: registrar,
      isHostWindowDocument: (event) => resolveBackendSenderWindow(event.sender) !== null,
      // Calls carry a sender window only for full app windows.
      isFullTrustDocument: (event) => resolveBackendSenderWindow(event.sender) !== null,
      // Companion windows are known only to Electron main, which has to check them before forwarding (#98034).
      isAppWindowDocument: () => true
    },
    () => runtime.parts.bots.getConnectorCloud()?.knownAccount() ?? null
  )
  const hostInitialization = started.then(() => {
    abortSignal.throwIfAborted()
    options.registerCleanup(options.installBridge())
  })
  registerBackendWslHosts(options, hostInitialization)
  await Promise.all([
    started,
    startSavedRuntimeEnvironments(
      store,
      () => {
        void sendBackendHostPush(hostSend, null, RUNTIME_ENVIRONMENT_CATALOG_CHANGED_CHANNEL, [])
      },
      hostInitialization
    )
  ])
}

function hasSubscriptionId(args: unknown): args is { subscriptionId: string } {
  return (
    !!args &&
    typeof args === 'object' &&
    'subscriptionId' in args &&
    typeof args.subscriptionId === 'string' &&
    args.subscriptionId.length > 0
  )
}

export function withServerStreams(
  direct: Required<BackendDocumentDirect>,
  pages: BackendDocumentSenderLifecycle,
  runtime: OrcaRuntimeService,
  store: Store,
  callHost: BackendSshOptions['callHost'],
  coreIpcHost: Pick<BackendCoreIpcHost, 'notify'>,
  feedSpeech: (
    sender: Electron.WebContents,
    channel: 'speech:audioBehind' | 'speech:feedAudio',
    args: unknown[]
  ) => void
): Required<BackendDocumentDirect> {
  const deps = serverSubscriptionDependencies(store, (id) =>
    runtime.parts.layout.remoteServerLayouts.isPureClientOrFrozen(id)
  )
  const controls = serverSubscriptionControls(deps)
  const previews = new WeakMap<BackendDocumentDelivery, BackendServerPreview>()
  return {
    ...direct,
    onAdmit(binding, send) {
      const popout = binding.role === 'popout'
      const delivery =
        process.parentPort && (binding.trust === 'full' || popout)
          ? new BackendDocumentDelivery((frame) => {
              if (popout && frame.t === 'server') {
                return send({ ...frame, t: 'tp', c: 'terminalPreview:serverEvent' })
              }
              return send(frame)
            })
          : undefined
      if (pages.admit(binding, delivery)) {
        direct.onAdmit(binding, popout ? send : (delivery?.send ?? send))
      }
    },
    onRetire(binding, reason) {
      direct.onRetire(binding, reason)
      pages.retire(binding)
    },
    onStream(binding, frame) {
      if (frame.t === 'ssh') {
        const channel = SSH_TERMINAL_INPUT.find((c) => c === frame.c)
        if (channel && binding.trust === 'full' && pages.delivery(binding)) {
          coreIpcHost.notify({ channel, args: [frame.p], senderId: binding.webContentsId })
        }
      } else if (frame.t === 'receipt') {
        pages.delivery(binding)?.confirm(frame.p)
      } else if (frame.t === 'speech') {
        const sender = pages.deviceSender(binding)
        if (sender && Array.isArray(frame.p)) {
          feedSpeech(
            sender,
            frame.c === 'speech:audioBehind' ? frame.c : 'speech:feedAudio',
            frame.p
          )
        }
      } else if (
        frame.c === 'terminalPreview:serverFrame' ||
        frame.c === 'terminalPreview:serverClose'
      ) {
        const delivery = pages.delivery(binding)
        const args = frame.p
        const preview = delivery && previews.get(delivery)
        if (
          !delivery ||
          !preview ||
          !hasSubscriptionId(args) ||
          args.subscriptionId !== preview.subscriptionId
        ) {
          return
        }
        if (frame.c === 'terminalPreview:serverClose') {
          previews.delete(delivery)
          controls.unsubscribe(delivery.hostId, preview.subscriptionId)
        } else {
          const bytes = preview.control('bytes' in args ? args.bytes : null)
          if (bytes) {
            controls.sendBinaryToOwnedSubscription(delivery.hostId, {
              subscriptionId: preview.subscriptionId,
              bytes
            })
          }
        }
      } else if (frame.t === 'server' && binding.trust === 'full') {
        const delivery = pages.delivery(binding)
        const args = frame.p
        if (!delivery || !hasSubscriptionId(args)) {
          return
        }
        if (frame.c === 'runtimeEnvironments:unsubscribe') {
          controls.unsubscribe(delivery.hostId, args.subscriptionId)
        } else {
          controls.sendBinaryToOwnedSubscription(delivery.hostId, args)
        }
      } else {
        direct.onStream(binding, frame)
      }
    },
    async invoke(binding, method, args, signal) {
      const popout = method === 'terminalPreview:serverOpen'
      if (!popout && !method.startsWith('runtimeEnvironments:')) {
        return direct.invoke(binding, method, args, signal)
      }
      const delivery = pages.delivery(binding)
      if (
        !delivery ||
        signal.aborted ||
        !hasSubscriptionId(args) ||
        (popout ? binding.role !== 'popout' : binding.trust !== 'full')
      ) {
        throw new Error('Server stream is unavailable.')
      }
      if (method === 'runtimeEnvironments:sendSubscriptionBinary') {
        return controls.sendBinaryToOwnedSubscription(delivery.hostId, args)
      }
      if (
        !('selector' in args) ||
        typeof args.selector !== 'string' ||
        !('method' in args) ||
        typeof args.method !== 'string'
      ) {
        throw new Error('Invalid server subscription.')
      }
      const document = serverStreamEndpoint(delivery, args.subscriptionId)
      if (popout) {
        const params = 'params' in args && args.params
        if (
          args.method !== 'terminal.multiplex' ||
          !params ||
          typeof params !== 'object' ||
          !('previewTerminal' in params) ||
          typeof params.previewTerminal !== 'string' ||
          !params.previewTerminal ||
          !args.selector ||
          args.selector.trim() !== args.selector
        ) {
          throw new Error('Invalid terminal preview.')
        }
        const preview = new BackendServerPreview(args.subscriptionId, params.previewTerminal)
        const previous = previews.get(delivery)
        if (previous) {
          controls.unsubscribe(delivery.hostId, previous.subscriptionId)
        }
        previews.set(delivery, preview)
        try {
          const allowed = await callHost({
            op: 'dashboardPreview',
            ptyId: toRemoteRuntimePtyId(preview.terminal, args.selector)
          })
          if (
            allowed !== true ||
            signal.aborted ||
            delivery.signal.aborted ||
            previews.get(delivery) !== preview
          ) {
            throw new Error('Terminal preview is unavailable.')
          }
          return await openServerSubscription(
            deps,
            document,
            {
              subscriptionId: preview.subscriptionId,
              selector: args.selector,
              method: 'terminal.multiplex',
              params: {},
              timeoutMs: 15_000,
              expectedEnvironmentPairingRevision:
                'expectedEnvironmentPairingRevision' in args &&
                typeof args.expectedEnvironmentPairingRevision === 'number'
                  ? args.expectedEnvironmentPairingRevision
                  : undefined
            },
            () => false
          )
        } catch (error) {
          if (previews.get(delivery) === preview) {
            previews.delete(delivery)
          }
          throw error
        }
      }
      return openServerSubscription(
        deps,
        document,
        {
          ...args,
          subscriptionId: args.subscriptionId,
          selector: args.selector,
          method: args.method
        },
        () => binding.trust === 'full' && pages.delivery(binding) === delivery
      )
    }
  }
}
