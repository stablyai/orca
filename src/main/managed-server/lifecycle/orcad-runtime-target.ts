import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { resolveOrcadDeploymentTargetFacts } from '../install/orcad-deployment-target'
import { OrcadHostUnsupportedError } from '../../orcad/diagnostics/orcad-host-unavailable'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { pinnedRuntimeTargetForHost } from '../install/pinned-runtime-host-target'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/** Lets a caller that knows the host kind add its own fix; the message is the one SSH shows. */
export class OrcadHostGlibcUnsupportedError extends OrcadHostUnsupportedError {
  constructor(target: string, glibc: string) {
    super(`No Kairo runtime supports ${target} with glibc ${glibc}.`)
  }
}

export async function resolveOrcadRuntimeTarget(options: {
  conn: OrcadHostTransport
  host: RemoteHostPlatform
  signal?: AbortSignal
  exec?: (command: string) => Promise<string>
}): Promise<NodeRuntimeTarget> {
  const facts = await resolveOrcadDeploymentTargetFacts(options)
  const target = pinnedRuntimeTargetForHost(facts)
  if (!target) {
    const glibc = facts.glibc ? `${facts.glibc.major}.${facts.glibc.minor}` : 'unknown'
    throw new OrcadHostGlibcUnsupportedError(facts.target, glibc)
  }
  return target
}
