import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'

/** Where the paired-runtime registry lives; read per call, after `app.setName` settles the casing. */
export function getRuntimeEnvironmentRegistryRoot(): string {
  return getAppEnvironment().getPath('userData')
}

/** The pairing a call to this environment should pin; throws for an environment no longer paired.
 *  A relayed WSL host pins its paired machine's pairing, which is what its calls are checked on. */
export async function readRegisteredPairingRevision(
  environmentId: string,
  userDataPath: string = getRuntimeEnvironmentRegistryRoot()
): Promise<number> {
  const relayed = parseRelayedWslHostEnvironmentId(environmentId)
  const environment = await resolveEnvironment(
    userDataPath,
    relayed?.pairedEnvironmentId ?? environmentId
  )
  return environment.pairingRevision ?? environment.createdAt
}
