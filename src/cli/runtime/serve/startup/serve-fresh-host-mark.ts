import { homedir } from 'node:os'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { ORCAD_AGENT_HOOK_FRESH_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

/**
 * `orca serve` unpacks the server into the data folder before starting it, so the server would always
 * find Orca's files there. This looks first, at every folder an Orca keeps in the account, and tells
 * the server through its environment. An inherited value is never trusted: each serve looks itself.
 * Windows never looks: its later hook check lists whole folders, so a server there stays automatic.
 */
export async function markServeFreshHost(
  resolveUserDataPath: () => string,
  env: NodeJS.ProcessEnv = process.env,
  active = AGENT_HOOK_CONSENT_ACTIVE,
  home?: string,
  platform = process.platform
): Promise<void> {
  if (!active) {
    return
  }
  env[ORCAD_AGENT_HOOK_FRESH_HOST_ENV] = ''
  if (platform === 'win32') {
    return
  }
  const { knownOrcaAccountRoots, readOrcaRootTrace, savedOrcaProfileMarkers } =
    await import('../../../../shared/agent-hook-listener/configuration/orca-root-trace-read.js')
  const userDataPath = resolveUserDataPath()
  const trace = readOrcaRootTrace(
    [userDataPath, ...knownOrcaAccountRoots(home ?? homedir(), env)],
    savedOrcaProfileMarkers(userDataPath)
  )
  if (trace === 'absent') {
    env[ORCAD_AGENT_HOOK_FRESH_HOST_ENV] = '1'
  }
}
