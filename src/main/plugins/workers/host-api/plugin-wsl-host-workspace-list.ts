import type { PluginWslHosts } from './plugin-wsl-hosts'
import { listPluginRuntimeWorkspaces } from './plugin-host-runtime-workspace-list'

/** Only WSL hosts known to be running may be contacted. */
export function listPluginWslHostWorkspaces(
  wslHosts: PluginWslHosts | null | undefined,
  signal?: AbortSignal
) {
  return listPluginRuntimeWorkspaces(
    wslHosts && {
      list: async () =>
        (await wslHosts.list()).map(({ environmentId, running }) => ({
          environmentId,
          offline: !running
        })),
      call: wslHosts.call.bind(wslHosts)
    },
    signal,
    'wsl'
  )
}
