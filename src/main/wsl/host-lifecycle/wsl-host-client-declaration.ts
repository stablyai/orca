/** Each ready control socket to a WSL host says which Orca installation it belongs to. */
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { ORCAD_DECLARE_CLIENT_METHOD } from '#shared/remote-runtime/orcad-lifecycle/orcad-peer-desktops-contract'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { wslHostClientInstanceId } from './wsl-host-client-instance'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

const DECLARE_TIMEOUT_MS = 10_000

type ControlRequest = (
  method: string,
  params: unknown,
  timeoutMs: number
) => Promise<RuntimeRpcResponse<unknown>>

/** Sent on the control socket itself, so the server ties the tag to exactly that socket. */
export async function declareWslHostClient(
  environmentId: string,
  request: ControlRequest,
  isWslHost: (environmentId: string) => boolean | Promise<boolean> = isWslHostEnvironment
): Promise<void> {
  if (!(await isWslHost(environmentId))) {
    return
  }
  void request(
    ORCAD_DECLARE_CLIENT_METHOD,
    { clientInstanceId: wslHostClientInstanceId() },
    DECLARE_TIMEOUT_MS
  )
    .then((response) => {
      // An older server lacks the method; it then has no peer check, so nothing reads the tag.
      if (!response.ok && !isMethodMissing(response.error, HOSTS_BEFORE.v1_4_244)) {
        console.warn('[wsl-hosts] The WSL host did not note this Orca:', response.error.message)
      }
    })
    .catch(() => {
      // A socket that dropped before the answer declares again on its next ready.
    })
}

async function isWslHostEnvironment(environmentId: string): Promise<boolean> {
  try {
    const environment = await resolveEnvironment(
      getAppEnvironment().getPath('userData'),
      environmentId
    )
    return environment.orcadDeployment?.kind === 'wsl'
  } catch {
    return false
  }
}
