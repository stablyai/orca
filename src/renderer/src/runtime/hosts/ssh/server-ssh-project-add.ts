import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import type { RelayedWslHostView } from '#shared/remote-runtime/relay/relayed-wsl-host-view'
import { readRelayedWslHosts } from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import type { Repo } from '#shared/repository/repo-types'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { refreshRelayedWslHostsFresh } from '../relayed-wsl-hosts/relayed-wsl-host-catalog'
import { addRuntimeSshRepo, browseRuntimeSshDirectory } from './runtime-ssh-target-management'

type ServerSshProject = Parameters<typeof addRuntimeSshRepo>[1]

/** The paired server's SSH host as this window reaches it through that server; null unless shared. */
async function sharedHostOf(
  serverEnvironmentId: string,
  sshTargetId: string
): Promise<RelayedWslHostView | null> {
  const find = (hosts: readonly RelayedWslHostView[]) =>
    hosts.find(
      (host) => host.pairedEnvironmentId === serverEnvironmentId && host.sshTargetId === sshTargetId
    ) ?? null
  // Connecting the host may have just set up its server, so a miss reads the list once more.
  return find(readRelayedWslHosts()) ?? find(await refreshRelayedWslHostsFresh(serverEnvironmentId))
}

/** Adds a project on a paired server's SSH host. It is saved on that host's own Orca server, whose
 *  environment id comes back with it. */
export async function addServerSshProject(
  serverEnvironmentId: string,
  project: ServerSshProject
): Promise<{ repo: Repo; runtimeEnvironmentId: string }> {
  const host = await sharedHostOf(serverEnvironmentId, project.connectionId)
  if (!host) {
    if (isWebClientLocation()) {
      throw new Error(
        translate(
          'ssh.serverProject.shareHostFirst',
          'This SSH host isn’t shared with paired devices. Share it and connect it, then try again.'
        )
      )
    }
    return {
      repo: await addRuntimeSshRepo(serverEnvironmentId, project),
      runtimeEnvironmentId: serverEnvironmentId
    }
  }
  if (host.needsUpdate) {
    throw new Error(
      translate(
        'ssh.serverProject.updateHostFirst',
        'Orca on this SSH host is too old to open from here. Reconnect the host to update it, then try again.'
      )
    )
  }
  // Only the host knows its home folder.
  const path = project.remotePath.startsWith('~')
    ? (
        await browseRuntimeSshDirectory(
          serverEnvironmentId,
          project.connectionId,
          project.remotePath
        )
      ).resolvedPath
    : project.remotePath
  const { repo } = await callRuntimeRpc(
    { kind: 'environment', environmentId: host.environmentId },
    'repo.add',
    {
      path,
      kind: project.kind ?? 'git',
      ...(project.displayName ? { displayName: project.displayName } : {})
    },
    { timeoutMs: 15_000, wake: true }
  )
  return { repo, runtimeEnvironmentId: host.environmentId }
}
