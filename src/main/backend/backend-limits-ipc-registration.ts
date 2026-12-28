import type { RateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  BACKEND_LIMITS_IPC_INVOKE_CHANNELS,
  RATE_LIMIT_IPC_CHANNELS,
  RATE_LIMIT_UPDATE_CHANNEL
} from '#shared/backend/backend-limits-ipc-channels'
import type { BackendStatusBarVisibilitySnapshot } from '#shared/backend/backend-window-host-contract'
import type { RuntimeNotifierWindow } from '../window/runtime-notifier/runtime-notifier-targets'
import type { BackendHostSend } from './backend-window-broadcast'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import type { Store } from '../persistence/loading-store/store'
import type { ProviderAccountStatusBarVisibilitySource } from '../providers/accounts/status-bar-usage-policy-sync'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import type { BackendExposedCoreServices } from './core-runtime'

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
  registrar: Pick<AgentHookIpcRegistrar, 'handle' | 'removeHandler'>
  store: Store
  services: BackendExposedCoreServices
}

export function createBackendLimitsWindowSync(
  rateLimits: RateLimitService,
  hostSend: BackendHostSend
) {
  let attached: RuntimeNotifierWindow | null = null
  const publish = (state: RateLimitState) => {
    void hostSend(null, RATE_LIMIT_UPDATE_CHANNEL, [state])
  }
  return (main: RuntimeNotifierWindow | null, hasWindows: boolean): void => {
    if (main && main !== attached) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The relay supplies window visibility, focus, lifecycle events and webContents.send.
      rateLimits.attach(main as Parameters<RateLimitService['attach']>[0], publish)
    } else if (!main) {
      rateLimits.setDesktopPublisher(hasWindows ? publish : null)
    }
    attached = main
  }
}

export function registerBackendLimitsIpcHandlers(
  options: RegisterBackendLimitsIpcOptions
): () => void {
  const { registrar, store, services } = options
  const accountServices = services.accountServices
  if (!accountServices) {
    return () => {}
  }
  const { rateLimits, codexAccounts } = accountServices
  registerLazyBackendIpcGroup(registrar, RATE_LIMIT_IPC_CHANNELS, async (ipc) => {
    const { registerRateLimitHandlers } = await import('../ipc/rate-limits')
    registerRateLimitHandlers(rateLimits, codexAccounts, () => store.getSettings(), ipc)
  })

  return () => {
    for (const channel of BACKEND_LIMITS_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
  }
}
