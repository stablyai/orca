import { PtyInputQueue } from './input-queue'
import { installPtyRendererGeometry } from './ipc/renderer-geometry'
import { installPtyRendererInput } from './ipc/renderer-input'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { installIdlePtyWindows } from './delivery/idle-pty-windows'
import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'
import { createLazyPtyChannels } from './ipc/lazy-pty-channels'
import { setRebindProviderListeners } from './provider/listener-lifecycle'
import { finishPtyShutdown } from './provider/liveness'
import { shutdownProviderAndDetectExit } from './provider/shutdown-detect'
import { deferProviderEvents } from './provider/deferred-events'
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
  let loaded: Loaded | undefined
  let loading: Promise<Loaded> | undefined
  let failed = false
  const inputQueue = new PtyInputQueue(() => (loaded ? undefined : load()), args.store)
  const windows = installIdlePtyWindows(inputQueue, (...params) =>
    loaded!.handlers.writeHeldInputAfterMove(loaded!.session, ...params)
  )
  const { holders } = windows
  const startup = installPtyBootstrap(args, installCliShim)
  const renderer = { runtime: args.runtime, ptyWindowHolders: holders, inputQueue }
  installPtyRendererInput(renderer, () => loaded!.session)
  let invalidateTail: PtyRuntimeControllerDeps['invalidateHiddenRendererPtyTail']
  installPtyRendererGeometry(renderer, (id) => invalidateTail?.(id))
  const channels = createLazyPtyChannels(windows, args, startup, load, () => !!loading, reportError)

  function load(): Promise<Loaded> {
    if (isHostShuttingDown()) {
      return Promise.reject(new LocalPtyHostShuttingDownError())
    }
    if (!loading) {
      failed = false
      // Only import failures are retryable. Installation can already have bound process-wide listeners.
      loading = loadHandlers().then(install, (error) => {
        events.resetBudget()
        loading = undefined
        throw error
      })
      void loading.catch((error) => {
        failed = true
        if (!windows.disposed) {
          reportError(error)
        }
      })
    }
    return loading
  }

  function install(handlers: Handlers): Loaded {
    if (windows.disposed || isHostShuttingDown()) {
      throw new LocalPtyHostShuttingDownError()
    }
    let controller!: PtySessionController
    let dependencies!: PtyRuntimeControllerDeps
    const session = channels.register(() =>
      handlers.installPtySession(args, startup, {
        windowState: {
          ptyWindowHolders: holders,
          inputQueue,
          retiredRejectedPtyIds: providerDeps.retiredRejectedPtyIds
        },
        publish(deps, methods) {
          invalidateTail = deps.invalidateHiddenRendererPtyTail
          dependencies = deps
          controller = methods
        }
      })
    )
    windows.adopt(session)
    const main = holders.getDefaultWindow()
    if (main) {
      handlers.attachMainPtyWindow(main)
    }
    const live = {
      handlers,
      session,
      controller,
      listeners: handlers.createPtyProviderListeners(session)
    }
    channels.publish()
    Object.assign(providerDeps, dependencies)
    Object.assign(runtimeController, controller)
    loaded = live
    events.replay(live.listeners)
    return live
  }

  function dispatch(run: (live: Loaded) => void): void {
    if (loaded) {
      run(loaded)
    } else {
      void load().then(run).catch(reportError)
    }
  }

  async function control<T>(
    id: string,
    run: (controller: PtySessionController) => Promise<T>,
    refused: T
  ): Promise<T> {
    const { current, release } = inputQueue.watchControl(
      id,
      startup.getLocalPtyProviderStartupPromise()
    )
    try {
      const { controller } = await load()
      return current() ? await run(controller) : refused
    } finally {
      release()
    }
  }

  // Upgrade the same object so outstanding pane claims and inventory generations stay valid.
  const providerDeps = {
    runtime: args.runtime,
    store: args.store,
    ...startup,
    inputQueue,
    finishPtyShutdown,
    shutdownProviderAndDetectExit,
    retiredRejectedPtyIds: new Map<string, NodeJS.Timeout>(),
    hasPendingExit: (id: string, incarnation?: string) => events.hasPendingExit(id, incarnation),
    deferSyntheticExit(event: Parameters<PtyIpcSession['sendPtyExitToRenderer']>[0]) {
      const deliver = () => {
        const { session } = loaded!
        session.rememberSyntheticKillExit(event.id, event.incarnationId)
        session.sendPtyExitToRenderer(event)
      }
      if (loaded) {
        deliver()
      } else {
        events.deferSyntheticExit(event, deliver)
      }
    }
  }
  const runtimeController = installPtyProviderController(
    providerDeps,
    {
      spawn: (opts) => load().then(({ controller }) => controller.spawn(opts)),
      adoptStablePane: (opts) => load().then(({ controller }) => controller.adoptStablePane(opts)),
      attach: (id) => load().then(({ controller }) => controller.attach(id)),
      prepareCodexAccountRestart: (opts) =>
        load().then(({ controller }) => controller.prepareCodexAccountRestart(opts)),
      stopAndWait: (id, opts) =>
        control(id, (controller) => controller.stopAndWait(id, opts), false),
      retireRejectedPty: (...params) =>
        dispatch(({ controller }) => controller.retireRejectedPty(...params)),
      clearBuffer: (id, apply) =>
        control(id, (controller) => controller.clearBuffer(id, apply), false),
      resetInputModes: (id, apply) =>
        control(id, (controller) => controller.resetInputModes(id, apply), false),
      serializeBuffer: (id, opts) =>
        load().then(({ controller }) => controller.serializeBuffer(id, opts))
    },
    onLiveSessions
  )

  // A retained daemon can publish exit or output before the inventory or renderer reaches us.
  const events = deferProviderEvents(load, reportError, (id) => inputQueue.delete(id))
  function bind(): void {
    subscribeToPtyProvider(events.listeners)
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
  function onLiveSessions(): boolean {
    if (isHostShuttingDown()) {
      return false
    }
    const admitted = !failed
    if (!loading) {
      void load()
    }
    return admitted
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
    if (isHostShuttingDown()) {
      return () => {}
    }
    if (serve) {
      // Serve already installed a session for headless clients before the first window.
      const handlers = await loadHandlers()
      if (isHostShuttingDown()) {
        return () => {}
      }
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
