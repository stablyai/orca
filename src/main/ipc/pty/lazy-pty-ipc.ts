import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { installIdlePtyWindows } from './delivery/idle-pty-windows'
import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'
import { createLazyPtyChannels } from './ipc/lazy-pty-channels'
import { setRebindProviderListeners } from './provider/listener-lifecycle'
import { finishPtyShutdown } from './provider/liveness'
import { shutdownProviderAndDetectExit } from './provider/shutdown-detect'
import { subscribeToPtyProvider, type PtyProviderListeners } from './provider/subscribe'
import {
  installPtyBootstrap,
  updatePtyWindowOptions,
  type InstallTerminalCliShim,
  type InstallPtyIpcArgs
} from './pty-bootstrap'
import { LocalPtyHostShuttingDownError } from './provider/local-startup-promises'
import { installPtyProviderController } from './runtime/provider-controller'
import type { PtySessionController } from './runtime/controller'
import type { PtyRuntimeControllerDeps } from './runtime/controller-deps'
import type { PtyIpcSession, PtyRendererDelivery } from './session'

async function loadHandlers() {
  const {
    installPtySession,
    attachMainPtyWindow,
    detachMainPtyWindow,
    createPtyProviderListeners,
    writeHeldInputAfterMove
  } = await import('./register-handlers')
  return {
    installPtySession,
    attachMainPtyWindow,
    detachMainPtyWindow,
    createPtyProviderListeners,
    writeHeldInputAfterMove
  }
}

type Handlers = Awaited<ReturnType<typeof loadHandlers>>
type Loaded = {
  handlers: Handlers
  session: PtyIpcSession
  controller: PtySessionController
  listeners: PtyProviderListeners
}

function reportError(error: unknown): void {
  console.error('[pty] Could not dispatch deferred terminal event', error)
}

function installDesktopPtyIpc(args: InstallPtyIpcArgs, installCliShim: InstallTerminalCliShim) {
  const windows = installIdlePtyWindows(load, reportError)
  const { holders } = windows
  const startup = installPtyBootstrap(args, installCliShim)
  let loaded: Loaded | undefined
  let loading: Promise<Loaded> | undefined
  const channels = createLazyPtyChannels(windows, args, load, () => !!loading, reportError)

  function load(): Promise<Loaded> {
    loading ??= loadHandlers().then((handlers) => {
      if (isHostShuttingDown()) {
        throw new LocalPtyHostShuttingDownError()
      }
      let controller!: PtySessionController
      const session = channels.register(() =>
        handlers.installPtySession(args, startup, {
          windowState: {
            ptyWindowHolders: holders,
            retiredRejectedPtyIds: providerDeps.retiredRejectedPtyIds
          },
          publish(deps, methods) {
            channels.publish()
            controller = methods
            Object.assign(providerDeps, deps)
            Object.assign(runtimeController, methods)
          }
        })
      )
      windows.adopt(session)
      const main = holders.getDefaultWindow()
      if (main) {
        handlers.attachMainPtyWindow(main)
      }
      loaded = {
        handlers,
        session,
        controller,
        listeners: handlers.createPtyProviderListeners(session)
      }
      return loaded
    })
    return loading
  }

  function dispatch(run: (live: Loaded) => void): void {
    if (loaded) {
      run(loaded)
    } else {
      void load().then(run).catch(reportError)
    }
  }

  // Upgrade the same object so outstanding pane claims and inventory generations stay valid.
  const providerDeps = {
    runtime: args.runtime,
    store: args.store,
    ...startup,
    finishPtyShutdown,
    shutdownProviderAndDetectExit,
    retiredRejectedPtyIds: new Map<string, NodeJS.Timeout>(),
    rememberSyntheticKillExit: (id, incarnation) =>
      dispatch(({ session }) => session.rememberSyntheticKillExit(id, incarnation)),
    sendPtyExitToRenderer: (event) =>
      dispatch(({ session }) => session.sendPtyExitToRenderer(event))
  } satisfies Partial<PtyRuntimeControllerDeps>
  const runtimeController = installPtyProviderController(
    providerDeps,
    {
      spawn: (opts) => load().then(({ controller }) => controller.spawn(opts)),
      adoptStablePane: (opts) => load().then(({ controller }) => controller.adoptStablePane(opts)),
      attach: (id) => load().then(({ controller }) => controller.attach(id)),
      prepareCodexAccountRestart: (opts) =>
        load().then(({ controller }) => controller.prepareCodexAccountRestart(opts)),
      stopAndWait: (id, opts) => load().then(({ controller }) => controller.stopAndWait(id, opts)),
      retireRejectedPty: (...params) =>
        dispatch(({ controller }) => controller.retireRejectedPty(...params)),
      clearBuffer: (id) => load().then(({ controller }) => controller.clearBuffer(id)),
      resetInputModes: (id) => load().then(({ controller }) => controller.resetInputModes(id)),
      serializeBuffer: (id, opts) =>
        load().then(({ controller }) => controller.serializeBuffer(id, opts))
    },
    onLiveSessions
  )

  // A retained daemon can publish exit or output before the inventory or renderer reaches us.
  function bind(): void {
    subscribeToPtyProvider({
      data: (event) => dispatch(({ listeners }) => listeners.data(event)),
      exit: (event) => dispatch(({ listeners }) => listeners.exit(event)),
      background: (event) => dispatch(({ listeners }) => listeners.background(event)),
      unavailable: (event) => dispatch(({ listeners }) => listeners.unavailable(event))
    })
  }
  setRebindProviderListeners(bind)
  bind()

  function attach(window: PtyRendererDelivery, next: InstallPtyIpcArgs) {
    if (loaded) {
      loaded.handlers.attachMainPtyWindow(window, next.options)
    } else {
      updatePtyWindowOptions(args, next)
      windows.setDefaultWindow(window)
    }
    return () => {
      if (loaded) {
        loaded.handlers.detachMainPtyWindow(window)
      } else if (holders.getDefaultSlot()?.window === window) {
        windows.setDefaultWindow(null)
      }
    }
  }
  function onLiveSessions(): void {
    if (!loading && !isHostShuttingDown()) {
      void load().catch(reportError)
    }
  }
  return { attach, onLiveSessions }
}

export function createDesktopPtyIpc(installCliShim: InstallTerminalCliShim) {
  let desktop: ReturnType<typeof installDesktopPtyIpc> | undefined

  async function attachWindow(
    window: PtyRendererDelivery,
    args: InstallPtyIpcArgs,
    serve = false
  ): Promise<() => void> {
    if (serve) {
      // Serve already installed a session for headless clients before the first window.
      const handlers = await loadHandlers()
      handlers.attachMainPtyWindow(window, args.options)
      return () => handlers.detachMainPtyWindow(window)
    }
    desktop ??= installDesktopPtyIpc(args, installCliShim)
    return desktop.attach(window, args)
  }

  function hydrate(
    store: NonNullable<InstallPtyIpcArgs['store']>,
    runtime: NonNullable<InstallPtyIpcArgs['runtime']>,
    localPtyProviderStartupReady?: Promise<void>
  ): void {
    const hydrateLocalPty = (): Promise<void> =>
      import('../../memory/hydrate-local-pty-registry').then(({ hydrateLocalPtyRegistryAtBoot }) =>
        hydrateLocalPtyRegistryAtBoot(
          store,
          (ptyId, worktreeId) =>
            runtime.windowOwnership.bindPty(
              ptyId,
              runtime.resolveWorkspaceIdentity(worktreeId, LOCAL_EXECUTION_HOST_ID)
            ),
          desktop?.onLiveSessions
        )
      )
    if (localPtyProviderStartupReady) {
      void localPtyProviderStartupReady.then(hydrateLocalPty).catch((error) => {
        console.warn(
          '[memory] Deferred pty-registry hydration skipped:',
          error instanceof Error ? error.message : String(error)
        )
      })
    } else {
      void hydrateLocalPty()
    }
  }

  return { attachWindow, hydrate }
}
