// Wires delegation on a host with an Orca Cloud control plane: the desktop, headless serve and orcad
// each install it for their own runtime, so a bot on any of them can delegate as its signed-in user.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { withCloudBuildDefaults } from '../../cloud-build-defaults'
import { getHostedSandboxConfig } from '../../hosted-sandbox/hosted-sandbox-config'
import { createHostedEnvironmentClient } from '../../hosted-sandbox/environments/hosted-environment-client'
import { ensureActiveOrcaProfile } from '../../orca-profiles/profile-index-store'
import { readOrcaCloudSession } from '../../orca-profiles/cloud-session/profile-cloud-session-store'
import { ORCA_ORG_HEADER_PERSONAL } from '../../hosted-sandbox/hosted-sandbox-org-fetch'
import { loadOrCreateHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'
import { createCloudDelegationClient } from './cloud-delegation-client'
import { installCloudDelegationService, type CloudDelegationHost } from './cloud-delegation-service'
import { pickDelegationEnvironment } from './cloud-delegation-environment'

/** The team capability that opens delegation (auth `cloud.bots`, DESIGN 9). */
export const CLOUD_BOTS_CAPABILITY = 'cloud.bots'

export function installHostCloudDelegation(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'notifyMessageArrived'>,
  userDataPath: string,
  registerCleanup: (cleanup: () => void) => void,
  env: NodeJS.ProcessEnv = process.env
): void {
  const packaged = getAppEnvironment().isPackaged()
  const config = getHostedSandboxConfig(userDataPath, withCloudBuildDefaults(env), packaged)
  if (!config || env.ORCA_CLOUD_DELEGATION === 'off') {
    return
  }
  const client = createCloudDelegationClient({
    baseUrl: config.controlPlaneUrl,
    getAccessToken: config.getAccessToken,
    fetch: config.fetch
  })
  const environments = createHostedEnvironmentClient({
    baseUrl: config.controlPlaneUrl,
    getAccessToken: config.getAccessToken,
    fetch: config.fetch
  })
  const session = () => {
    const { profile } = ensureActiveOrcaProfile(userDataPath)
    const read = profile.cloud ? readOrcaCloudSession(profile.id, userDataPath) : null
    return read?.status === 'found' ? read.session : null
  }
  const host: CloudDelegationHost = {
    enabled: () => session()?.capabilities.flags[CLOUD_BOTS_CAPABILITY] === true,
    client: () => (session() ? client : null),
    account: () =>
      ensureActiveOrcaProfile(userDataPath).profile.cloud?.activeOrgId ?? ORCA_ORG_HEADER_PERSONAL,
    installationId: () => loadOrCreateHostInstallationId(userDataPath),
    environmentFor: async (slug) =>
      pickDelegationEnvironment((await environments.list()).environments, slug)
  }
  const service = installCloudDelegationService(runtime, host)
  registerCleanup(() => service.dispose())
}
