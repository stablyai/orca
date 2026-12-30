import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { PluginPairedRuntimeHosts } from '../workers/host-api/plugin-paired-runtime-hosts'

/** The paired Orca servers the desktop sidebar lists, read and called as the sidebar does. */
export function createDesktopPluginPairedRuntimeHosts(
  userDataPath: string
): PluginPairedRuntimeHosts {
  return {
    async list() {
      // Loaded on first use: most plugins never list workspaces.
      const [store, manualDisconnect, connections] = await Promise.all([
        import('#shared/remote-runtime/host-store/runtime-environment-store'),
        import('../../runtime/environments/connectivity/runtime-environment-manual-disconnect'),
        import('../../runtime/environments/connections/runtime-environment-request-connections')
      ])
      const environments = await store.listEnvironments(userDataPath)
      return environments
        .filter((environment) => !isWslHostRuntimeEnvironment(environment))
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
        {
          signal,
          background: true,
          responseTimeoutMs: timeoutMs,
          preparation: { wslStart: 'never', background: true }
        }
      )
      if (!response.ok) {
        throw new Error(response.error.code)
      }
      return response.result
    }
  }
}
