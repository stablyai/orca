import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'

/** An SSH reconnect strands the old forward, and a verified server's status owner no longer probes it back. */
export async function reopenSshTunnelBeforeControlDial(
  userDataPath: string,
  environmentId: string
): Promise<void> {
  const environment = await resolveEnvironment(userDataPath, environmentId).catch(() => null)
  if (environment?.connectionDependency !== 'ssh-tunnel') {
    return
  }
  const { rebuildOrcadManagedTunnelOverLiveSsh } =
    await import('../../../managed-server/lifecycle/orcad-managed-tunnel')
  await rebuildOrcadManagedTunnelOverLiveSsh(userDataPath, environment)
}
