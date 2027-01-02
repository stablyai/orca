import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'
import type { PluginWslHosts } from '../workers/host-api/plugin-wsl-hosts'
import {
  getWslHostService,
  onWslHostStatusesChanged
} from '../../wsl/host-lifecycle/wsl-host-service-instance'

/** This computer's WSL hosts, as the desktop last saw them. Never starts, wakes or keeps one awake. */
export function createDesktopPluginWslHosts(userDataPath: string): PluginWslHosts {
  return {
    async list() {
      // Loaded on first use: most plugins never list workspaces.
      const [{ listRelayableEnvironments }, { isWslHostIdleStopped }] = await Promise.all([
        import('../../runtime/environments/mobile-relay/relayable-runtime-environments'),
        import('../../wsl/host-lifecycle/wsl-host-idle-stop')
      ])
      const statuses = new Map(
        (getWslHostService()?.getStatuses() ?? []).map(({ environmentId, state }) => [
          environmentId,
          state
        ])
      )
      return (await listRelayableEnvironments(userDataPath)).flatMap(({ environment, reach }) =>
        // Only this computer's WSL hosts have a reach; one Orca stopped idle reads as ready.
        reach
          ? [
              {
                environmentId: environment.id,
                running: reach === 'ready' && !isWslHostIdleStopped(environment.id),
                connecting: ['connecting', 'reconnecting'].includes(
                  statuses.get(environment.id) ?? ''
                )
              }
            ]
          : []
      )
    },
    onChanged: onWslHostStatusesChanged,
    async movedTo({ repoId, path }) {
      const [{ isWslMoveFenceReadable, wslMoveHostDistro }, { mayBeInWsl }] = await Promise.all([
        import('../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'),
        import('../../persistence/moving-wsl-projects/quiescence/wsl-move-unread-journal-folders')
      ])
      if (!isWslMoveFenceReadable() && mayBeInWsl(path)) {
        throw new PluginHostCallError(
          'action_failed',
          'Orca cannot read whether this project moved to a WSL host, so it did not open it'
        )
      }
      const distro = wslMoveHostDistro({ repoId })?.toLowerCase()
      if (!distro) {
        return null
      }
      const { listRelayableEnvironments } =
        await import('../../runtime/environments/mobile-relay/relayable-runtime-environments')
      const host = (await listRelayableEnvironments(userDataPath)).find(
        ({ environment }) =>
          isWslHostRuntimeEnvironment(environment) &&
          environment.orcadDeployment.distro.toLowerCase() === distro
      )
      return { environmentId: host?.environment.id ?? null }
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
