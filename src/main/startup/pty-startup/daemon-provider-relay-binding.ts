import { isAbsolute } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import { nativeChatIdleStopMs } from '#shared/native-chat/settings/native-chat-idle-stop'
import { configureKeptToolGrants } from '../../bots/tool-relay/kept-tool-grants'
import { getDaemonRuntimeDirPath } from '../../daemon/launch/daemon-launch-paths'
import { reportDaemonPtyCwdVerdict } from '../../daemon/observability/daemon-adoption-telemetry-event'
import {
  canProbeProviderRuntimeDir,
  getCachedAppProviderOwnerScope,
  prepareAppProviderOwnerScope,
  resolveStandaloneAppProviderOwnerScope
} from '../../daemon/process-scopes/app-provider-owner-scope'
import { userManagerOutlivesCaller } from '../../daemon/process-scopes/daemon-user-manager-lifetime'
import {
  initializeAppProviderOwnerScope,
  wrapProviderOwnerInTerminalScope
} from '../../daemon/process-scopes/terminal-scopes-runtime'
import {
  adoptExistingLazyRelayClients,
  currentLazyRelayClient,
  ensureLazyRelayClient
} from '../../daemon/provider-relay/lazy-relay-daemon-host'
import {
  ensureDaemonPtyProviderInitialized,
  getCurrentDaemonLastAuthenticatedIdentity,
  getDaemonEndpointFacts,
  getDaemonProvider,
  getInFlightDaemonProviderInit,
  getProviderProcessHostClient,
  getProviderRelayHostClient,
  getProviderRelayHostClients,
  isDeferredDaemonInitPending
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { newerDaemonUnreachable } from '../../daemon/providers/routing/daemon-newer-protocol-relay-clients'
import {
  installProviderOwnerScope,
  installProviderProcessHost,
  type ProviderOwnerScope
} from '../../provider-process/provider-process-spawn'
import { installProviderRelayRoute } from '../../provider-relay/app-provider-relays'
import { connectedRelayClient } from '../../provider-relay/provider-relay-connected-client'

function readRelayRuntimeDir(): string | null {
  const activeDir = getDaemonEndpointFacts()?.runtimeDir ?? null
  if (activeDir) {
    return activeDir
  }
  try {
    return getDaemonRuntimeDirPath()
  } catch {
    return null
  }
}

function prepareDesktopOwnerScope(
  env: NodeJS.ProcessEnv
): Promise<ProviderOwnerScope | undefined> | null {
  const pending = prepareAppProviderOwnerScope()
  const dir = env.XDG_RUNTIME_DIR
  if (!dir || !isAbsolute(dir) || (!pending && !canProbeProviderRuntimeDir())) {
    return pending?.then(() => undefined) ?? null
  }
  // A launch-specific runtime must never select the manager for another provider.
  return Promise.resolve(pending).then(async (): Promise<ProviderOwnerScope | undefined> => {
    if (!canProbeProviderRuntimeDir()) {
      return undefined
    }
    const scope = await resolveStandaloneAppProviderOwnerScope({
      env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: dir },
      canonicalRuntimeDir: null,
      allowPrivateSocket: true
    })
    return scope
      ? (file, args, childEnv) => wrapProviderOwnerInTerminalScope(file, args, childEnv, scope)
      : undefined
  })
}

async function prepareServeProviderScopes(): Promise<boolean> {
  // A system service can outlive the user manager after SSH logout (#24201).
  if (!(await userManagerOutlivesCaller({ log: () => {} }))) {
    return false
  }
  await initializeAppProviderOwnerScope(getDaemonEndpointFacts()?.pidPath ?? null)
  return true
}

export function installServeProviderScope(): void {
  if (process.platform === 'linux') {
    // Only direct runs need this probe. Relayed chats already use the daemon's scope.
    let preparing: Promise<boolean> | undefined
    installProviderOwnerScope(null, async (env) => {
      if (!getCachedAppProviderOwnerScope()) {
        // Share one check between concurrent launches, but never keep a failed one.
        preparing ??= prepareServeProviderScopes()
          .catch(() => false)
          .finally(() => {
            preparing = undefined
          })
        if (!(await preparing)) {
          return undefined
        }
      }
      return (await prepareDesktopOwnerScope(env)) ?? wrapProviderOwnerInTerminalScope
    })
  }
}

export function initializeDesktopProviderScope(): void {
  if (process.platform === 'linux') {
    void initializeAppProviderOwnerScope(getDaemonEndpointFacts()?.pidPath ?? null)
  }
}

export function installDesktopDaemonProviderRoutes(options: {
  appVersion: string
  store: () => Pick<Store, 'getSettings' | 'getBots'> | null
  daemonReady: () => Promise<unknown>
  admitSpawn?: () => Promise<() => void>
}): void {
  if (process.platform === 'darwin') {
    installProviderProcessHost(
      async () => {
        await options.daemonReady()
        await ensureDaemonPtyProviderInitialized()
        const primary = getProviderProcessHostClient()
        if (!primary) {
          return null
        }
        let identity = primary.getDaemonIdentity()
        if (identity === null) {
          const lastIdentity = getCurrentDaemonLastAuthenticatedIdentity()
          if (lastIdentity !== null && !lastIdentity.providerSpawn) {
            return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
          }
          identity = (await connectedRelayClient(primary))?.getDaemonIdentity() ?? null
          if (identity === null && lastIdentity?.providerSpawn) {
            return primary
          }
        }
        if (identity?.providerSpawn) {
          return primary
        }
        return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
      },
      (verdict) => {
        void reportDaemonPtyCwdVerdict({
          ...verdict,
          pidPath: getDaemonEndpointFacts()?.pidPath ?? null
        })
      },
      {
        needsColdStart: () => !getDaemonProvider() && isDeferredDaemonInitPending(),
        prepareHost: async () => {
          await options.daemonReady()
          await ensureDaemonPtyProviderInitialized()
        }
      }
    )
  }
  if (process.platform === 'linux') {
    installProviderOwnerScope(wrapProviderOwnerInTerminalScope, prepareDesktopOwnerScope)
  }
  // Chat agents run under the terminal daemon so they outlive a restart.
  installProviderRelayRoute({
    current: async (mode) => {
      await options.daemonReady()
      if (mode === 'existing-only') {
        await getInFlightDaemonProviderInit()
        return currentLazyRelayClient() ?? getProviderRelayHostClient()
      }
      await ensureDaemonPtyProviderInitialized()
      const primary = getProviderRelayHostClient()
      if (!primary) {
        return null
      }
      let identity = primary.getDaemonIdentity()
      if (identity === null) {
        const lastIdentity = getCurrentDaemonLastAuthenticatedIdentity()
        if (lastIdentity !== null && !lastIdentity.providerRelay) {
          return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
        }
        identity = (await connectedRelayClient(primary))?.getDaemonIdentity() ?? null
        if (identity === null && lastIdentity?.providerRelay) {
          return primary
        }
      }
      if (identity?.providerRelay) {
        return primary
      }
      return ensureLazyRelayClient(getDaemonEndpointFacts()?.runtimeDir ?? null)
    },
    all: async () => {
      await options.daemonReady()
      await getInFlightDaemonProviderInit()
      // Preserve disconnected clients (reconnecting adapters and newer-protocol daemons) so liveness can connect them.
      const clients = getProviderRelayHostClients().filter((client) => {
        const identity = client.getDaemonIdentity()
        return identity === null || identity.providerRelay === true
      })
      const lazyClients = await adoptExistingLazyRelayClients(readRelayRuntimeDir())
      return [...lazyClients.filter((client) => !clients.includes(client)), ...clients]
    },
    appVersion: options.appVersion,
    ...(options.admitSpawn ? { admitSpawn: options.admitSpawn } : {}),
    idleStopMs: () => nativeChatIdleStopMs(options.store()?.getSettings()),
    heldByNewerOrca: (instance) => newerDaemonUnreachable(instance),
    ...(process.platform === 'win32' && {
      windowsAccessDenied: async ({ instance, pid, startedAtMs }) => {
        const dir = readRelayRuntimeDir()
        if (!dir) {
          return false
        }
        const { windowsDaemonPipeAccessDenied } =
          await import('../../daemon/launch/daemon-generation-liveness')
        return windowsDaemonPipeAccessDenied(dir, { launchNonce: instance, pid, startedAtMs })
      }
    })
  })
  // Bots' tool grants kept by the daemon for agents that outlive the app; deleted bots' are dropped.
  configureKeptToolGrants({ bots: () => options.store()?.getBots() ?? null })
}
