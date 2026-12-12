import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { LAUNCH_ACCOUNT_GRANT_ENV } from '../../../../shared/agent-accounts/launch-account-pin'
import { gatewayForwarderUrl } from '../../../credential-gateway/credential-gateway-host-forwarder'
import { CLAUDE_AUTH_ENV_VARS } from '../../../claude-accounts/runtime-auth/environment'
import {
  parseGrantMarker,
  readStoredGrant,
  GATEWAY_CODEX_TOKEN_ENV,
  workerClaudeHome
} from './worker-account-grant-store'

/**
 * The last step before a granted launch spawns: put the grant's login into the process env, which
 * Orca never captures, and drop every competing Claude login so the grant is the one that runs.
 * A grant that is gone (revoked or cleaned up) refuses the launch instead of running another login.
 */
export async function applyGrantedLaunchLogin(
  env: Record<string, string>,
  userDataPath: string
): Promise<void> {
  const marker = env[LAUNCH_ACCOUNT_GRANT_ENV]
  if (marker === undefined) {
    return
  }
  const grant = parseGrantMarker(marker)
  const stored = grant ? await readStoredGrant(userDataPath, grant.peer, grant.grantId) : null
  if (!stored?.token || !stored.gatewayUrl?.startsWith('https://')) {
    throw new Error('The account this worker was given is no longer on this computer.')
  }
  for (const key of [...CLAUDE_AUTH_ENV_VARS, 'OPENAI_API_KEY']) {
    delete env[key]
  }
  const gatewayUrl = (await gatewayForwarderUrl(stored.gatewayUrl)) ?? stored.gatewayUrl
  if (stored.agent === 'claude') {
    // A login created here must not carry over to another account's launch.
    const home = await workerClaudeHome(userDataPath, stored.peer)
    await rm(join(home, '.credentials.json'), { force: true })
    env.ANTHROPIC_BASE_URL = `${gatewayUrl}/anthropic`
    env.ANTHROPIC_AUTH_TOKEN = stored.token
  }
  // Codex's provider key, and what the host's npm config reads the registry token from.
  env[GATEWAY_CODEX_TOKEN_ENV] = stored.token
  addGatewayGitHeader(env, gatewayUrl, stored.token)
}

/** git in this process tree presents the launch's token to the credential gateway, and only to the credential gateway:
 *  appended to any GIT_CONFIG_* entries the env already has, never written to a file. */
function addGatewayGitHeader(
  env: Record<string, string>,
  gatewayBase: string,
  token: string
): void {
  const count = Number(env.GIT_CONFIG_COUNT ?? '0')
  const next = Number.isInteger(count) && count >= 0 ? count : 0
  env[`GIT_CONFIG_KEY_${next}`] = `http.${gatewayBase}/.extraHeader`
  env[`GIT_CONFIG_VALUE_${next}`] = `Authorization: Bearer ${token}`
  env.GIT_CONFIG_COUNT = String(next + 1)
}
