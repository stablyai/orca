import { EventEmitter } from 'node:events'
import {
  BACKEND_LIMITS_IPC_INVOKE_CHANNELS,
  RATE_LIMIT_IPC_CHANNELS,
  RATE_LIMIT_UPDATE_CHANNEL,
  RATE_LIMIT_USAGE_UPDATE_CHANNEL
} from '#shared/backend/backend-limits-ipc-channels'
import type { BackendCoreIpcHostSendChannel } from '#shared/backend/backend-runtime-contract'
import {
  BackendWindowVisibilityStateSchema,
  type BackendStatusBarVisibilitySnapshot,
  type BackendWindowTableRow
} from '#shared/backend/backend-window-host-contract'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import type { Store } from '../persistence/loading-store/store'
import type { ProviderAccountStatusBarVisibilitySource } from '../providers/accounts/status-bar-usage-policy-sync'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import type { BackendExposedCoreServices } from './core-runtime'

type RateLimitAttachedWindow = Parameters<RateLimitService['attach']>[0]

type MainWindowProxyState = {
  windowId: number
  rendererId: number
  visible: boolean
  minimized: boolean
  focused: boolean
  destroyed: boolean
  readonly emitter: EventEmitter
  readonly window: RateLimitAttachedWindow
}

export type BackendStatusBarVisibilityController = {
  readonly source: ProviderAccountStatusBarVisibilitySource
  apply: (next: BackendStatusBarVisibilitySnapshot) => void
  dispose: () => void
}

/** Tracks main's two status-bar answers from `window:visibility`, falling back to saved settings first. */
export function createBackendStatusBarVisibility(): BackendStatusBarVisibilityController {
  let latest: BackendStatusBarVisibilitySnapshot | null = null
  const listeners = new Set<() => void>()
  return {
    source: {
      isAnyVisible: (mainStatusBarVisible) =>
        latest
          ? mainStatusBarVisible
            ? latest.whenMainVisible
            : latest.whenMainHidden
          : mainStatusBarVisible,
      onChanged: (listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    },
    apply(next) {
      if (
        latest &&
        latest.whenMainVisible === next.whenMainVisible &&
        latest.whenMainHidden === next.whenMainHidden
      ) {
        return
      }
      latest = {
        whenMainVisible: next.whenMainVisible,
        whenMainHidden: next.whenMainHidden
      }
      for (const listener of Array.from(listeners)) {
        listener()
      }
    },
    dispose() {
      latest = null
      listeners.clear()
    }
  }
}

export type RegisterBackendLimitsIpcOptions = {
  registrar: Pick<AgentHookIpcRegistrar, 'handle' | 'removeHandler' | 'on' | 'removeListener'>
  store: Store
  services: BackendExposedCoreServices
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void> | void
  applyStatusBarVisibility?: (next: BackendStatusBarVisibilitySnapshot) => void
}

/** Registers rate-limit IPC handlers and follows desktop window/status-bar facts in the backend. */
export function registerBackendLimitsIpcHandlers(
  options: RegisterBackendLimitsIpcOptions
): () => void {
  const { registrar, store, services, hostSend, applyStatusBarVisibility } = options
  const accountServices = services.accountServices
  if (!accountServices) {
    return () => {}
  }
  const { rateLimits, codexAccounts } = accountServices
  let disposed = false
  let mainProxy: MainWindowProxyState | null = null

  const createMainWindowProxy = (
    row: BackendWindowTableRow,
    fallbackVisible: boolean
  ): MainWindowProxyState => {
    const emitter = new EventEmitter().setMaxListeners(0)
    const state: MainWindowProxyState = {
      windowId: row.windowId,
      rendererId: row.rendererId,
      visible: row.visible ?? fallbackVisible,
      minimized: row.minimized ?? false,
      focused: row.focused,
      destroyed: false,
      emitter,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RateLimitService only calls isDestroyed/isVisible/isMinimized/isFocused, event hooks, and webContents.send('rateLimits:usageUpdate').
      window: {
        isDestroyed: () => state.destroyed,
        isVisible: () => !state.destroyed && state.visible,
        isMinimized: () => !state.destroyed && state.minimized,
        isFocused: () => !state.destroyed && state.focused,
        on: (event: string, listener: () => void) => emitter.on(event, listener),
        removeListener: (event: string, listener: () => void) =>
          emitter.removeListener(event, listener),
        webContents: {
          send: (channel: string, ...args: unknown[]) => {
            if (disposed || state.destroyed) {
              return
            }
            if (channel === RATE_LIMIT_USAGE_UPDATE_CHANNEL) {
              void hostSend(state.rendererId, RATE_LIMIT_USAGE_UPDATE_CHANNEL, args)
            }
          }
        }
      } as unknown as RateLimitAttachedWindow
    }
    return state
  }

  const closeMainWindowProxy = (): void => {
    const current = mainProxy
    if (!current) {
      return
    }
    mainProxy = null
    if (!current.destroyed) {
      current.destroyed = true
      current.emitter.emit('closed')
      current.emitter.removeAllListeners()
    }
  }

  const onVisibility = (_event: unknown, payload: unknown): void => {
    if (disposed) {
      return
    }
    const parsed = BackendWindowVisibilityStateSchema.safeParse(payload)
    if (!parsed.success) {
      return
    }
    if (parsed.data.statusBarVisible) {
      applyStatusBarVisibility?.(parsed.data.statusBarVisible)
    }
    const mainRow = parsed.data.windows.find(
      (row) => row.windowKey === MAIN_WINDOW_KEY && row.windowId > 0 && row.rendererId > 0
    )
    if (!mainRow) {
      closeMainWindowProxy()
      return
    }
    const nextVisible = mainRow.visible ?? parsed.data.visible
    const nextMinimized = mainRow.minimized ?? false
    const nextFocused = mainRow.focused
    if (!mainProxy || mainProxy.windowId !== mainRow.windowId) {
      closeMainWindowProxy()
      mainProxy = createMainWindowProxy(mainRow, parsed.data.visible)
      rateLimits.attach(mainProxy.window, (rateLimitState) => {
        if (!disposed) {
          void hostSend(null, RATE_LIMIT_UPDATE_CHANNEL, [rateLimitState])
        }
      })
      return
    }
    const prevVisible = mainProxy.visible
    const prevMinimized = mainProxy.minimized
    const prevFocused = mainProxy.focused
    mainProxy.rendererId = mainRow.rendererId
    mainProxy.visible = nextVisible
    mainProxy.minimized = nextMinimized
    mainProxy.focused = nextFocused
    if (nextVisible && !nextMinimized) {
      if (!prevVisible) {
        mainProxy.emitter.emit('show')
      } else if (prevMinimized) {
        mainProxy.emitter.emit('restore')
      } else if (!prevFocused && nextFocused) {
        mainProxy.emitter.emit('focus')
      } else if (prevFocused && !nextFocused) {
        mainProxy.emitter.emit('blur')
      }
    } else if (prevVisible && !nextVisible) {
      mainProxy.emitter.emit('hide')
    } else if (!prevMinimized && nextMinimized) {
      mainProxy.emitter.emit('minimize')
    } else if (prevFocused && !nextFocused) {
      mainProxy.emitter.emit('blur')
    }
  }

  registrar.on('window:visibility', onVisibility)

  registerLazyBackendIpcGroup(registrar, RATE_LIMIT_IPC_CHANNELS, async (ipc) => {
    const { registerRateLimitHandlers } = await import('../ipc/rate-limits')
    registerRateLimitHandlers(rateLimits, codexAccounts, () => store.getSettings(), ipc)
  })

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    registrar.removeListener?.('window:visibility', onVisibility)
    closeMainWindowProxy()
    for (const channel of BACKEND_LIMITS_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
  }
}
