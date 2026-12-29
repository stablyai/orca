import type { PluginWslHosts } from '../workers/host-api/plugin-wsl-hosts'

/** This computer's WSL hosts, as the desktop last saw them. Never starts, wakes or keeps one awake. */
export function createDesktopPluginWslHosts(userDataPath: string): PluginWslHosts {
  return {
    async list() {
      // Loaded on first use: most plugins never list workspaces.
      const [{ listRelayableEnvironments }, { isWslHostIdleStopped }] = await Promise.all([
        import('../../runtime/environments/mobile-relay/relayable-runtime-environments'),
        import('../../wsl/host-lifecycle/wsl-host-idle-stop')
      ])
      return (await listRelayableEnvironments(userDataPath)).flatMap(({ environment, reach }) =>
        // Only this computer's WSL hosts have a reach; one Orca stopped idle reads as ready.
        reach
          ? [
              {
                environmentId: environment.id,
                running: reach === 'ready' && !isWslHostIdleStopped(environment.id)
              }
            ]
          : []
      )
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
