import { homedir } from 'node:os'
import { join } from 'node:path'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { ORCAD_AGENT_HOOK_FRESH_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

/**
 * `orca serve` unpacks the server into the data folder before starting it, so the server would always
 * find Orca's files there. This looks first, and tells the server through its environment. A value
 * already set came from this same serve re-running itself, and is kept.
 */
export async function markServeFreshHost(
  userDataPath: string,
  env: NodeJS.ProcessEnv = process.env,
  active = AGENT_HOOK_CONSENT_ACTIVE,
  home = homedir()
): Promise<void> {
  if (!active || env[ORCAD_AGENT_HOOK_FRESH_HOST_ENV] !== undefined) {
    return
  }
  const { readOrcaRootTrace, savedOrcaProfileMarkers } =
    await import('../../../../shared/agent-hook-listener/configuration/orca-root-trace-read.js')
  const trace = readOrcaRootTrace(
    [userDataPath, join(home, '.orca')],
    savedOrcaProfileMarkers(userDataPath)
  )
  env[ORCAD_AGENT_HOOK_FRESH_HOST_ENV] = trace === 'absent' ? '1' : ''
}
