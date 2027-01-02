import type { PluginPairedRuntimeHosts } from '../workers/host-api/plugin-paired-runtime-hosts'
import { WORKTREE_CREATE_TIMEOUT_MS } from '#shared/worktree/creation/worktree-create-timeout'

function remoteFailure(error: { code: string; message: string; data?: unknown }): Error {
  return Object.assign(new Error(error.message), {
    code: error.code,
    ...(error.data === undefined ? {} : { data: error.data })
  })
}

/** The paired Orca servers the desktop sidebar lists, read and called as the sidebar does. */
export function createDesktopPluginPairedRuntimeHosts(
  userDataPath: string
): PluginPairedRuntimeHosts {
  return {
    async list() {
      const [store, wslGate, manualDisconnect, connections] = await Promise.all([
        import('#shared/remote-runtime/host-store/runtime-environment-store'),
        import('../../wsl/host-lifecycle/wsl-host-gate'),
        import('../../runtime/environments/connectivity/runtime-environment-manual-disconnect'),
        import('../../runtime/environments/connections/runtime-environment-request-connections')
      ])
      const environments = await store.listEnvironments(userDataPath)
      return environments
        .filter((environment) => !wslGate.isGatedOffWslHost(environment))
        .map((environment) => {
          const snapshot = connections.getRuntimeEnvironmentStatusSnapshot(environment.id)
          return {
            environmentId: environment.id,
            offline:
              manualDisconnect.isRuntimeEnvironmentManuallyDisconnected(environment.id) ||
              snapshot?.retired === true ||
              snapshot?.verification === 'blocked' ||
              snapshot?.verification === 'unavailable'
          }
        })
    },
    async call(environmentId, method, params, { timeoutMs, signal }) {
      const { callRuntimeEnvironment } =
        await import('../../runtime/environments/requests/runtime-environment-transport-routing')
      const response = await callRuntimeEnvironment(
        userDataPath,
        environmentId,
        method,
        params,
        timeoutMs,
        undefined,
        undefined,
        { signal, background: true, responseTimeoutMs: timeoutMs }
      )
      if (!response.ok) {
        throw remoteFailure(response.error)
      }
      return response.result
    },
    async effect(environmentId, method, params, { signal, beforeEffect }) {
      const { callRuntimeEnvironment } =
        await import('../../runtime/environments/requests/runtime-environment-transport-routing')
      const timeoutMs =
        method === 'worktree.create' || method === 'agent.launch'
          ? WORKTREE_CREATE_TIMEOUT_MS
          : undefined
      const response = await callRuntimeEnvironment(
        userDataPath,
        environmentId,
        method,
        params,
        timeoutMs,
        undefined,
        undefined,
        {
          ...(signal ? { signal } : {}),
          wake: true,
          personAsked: true,
          // Recheck plugin consent on the connection immediately before the request is written.
          // `onDispatched` is too late: it observes a mutation that has already left Orca.
          prepareGuard: async () => () => beforeEffect()
        }
      )
      if (!response.ok) {
        throw remoteFailure(response.error)
      }
      return response.result
    }
  }
}
