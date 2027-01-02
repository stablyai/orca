import { gatewayClientMaterial, writeGatewayClientFile } from './gateway-client-store'
import {
  CREDENTIAL_GATEWAY_TOKEN_ENV,
  credentialGatewayEnv
} from '../../../../credential-gateway/credential-gateway-env'
import { setGatewayGitRewrites } from '../../../../git/command-runner/git-environment/credential-gateway-git-rewrites'
import { gatewayForwarderUrl } from '../../../../credential-gateway/credential-gateway-host-forwarder'

/** Forges whose git traffic goes through the coordinator's gateway; their own addresses are never used. */
const GATEWAY_FORGES = ['github.com', 'gitlab.com'] as const

/** The host's loopback forwarder to the credential gateway (fixed, so host config can name it). */
export function gatewayForwarderBase(): string {
  const port = Number(credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_FORWARDER_PORT') ?? 6791)
  return `http://127.0.0.1:${Number.isInteger(port) && port > 0 && port < 65_536 ? port : 6791}`
}

export type GatewayHostToolConfig = {
  /** Git settings for a launch's environment (as GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n pairs);
   *  the launcher appends its own Authorization header entry and sets GIT_CONFIG_COUNT. */
  gitConfig: [key: string, value: string][]
  /** For NPM_CONFIG_USERCONFIG: the registry and a token read from ORCA_CREDENTIAL_GATEWAY_TOKEN. */
  npmrcPath: string
  /** This host's forwarder, which a launch's Authorization header is scoped to. */
  forwarderBase: string
}

/**
 * How git and npm on this host reach the forges and the registry only through the coordinator:
 * every HTTPS and SSH form of a gateway forge is rewritten to the forwarder, and npm's registry is
 * the forwarder's. Nothing secret is written: the token comes from the launch's environment.
 * Null until a coordinator has set this host's gateway.
 */
export async function gatewayHostToolConfig(): Promise<GatewayHostToolConfig | null> {
  if (!(await gatewayClientMaterial())) {
    return null
  }
  const base = gatewayForwarderBase()
  const gitConfig: [string, string][] = GATEWAY_FORGES.flatMap((forge) =>
    [`https://${forge}/`, `git@${forge}:`, `ssh://git@${forge}/`].map((form): [string, string] => [
      `url.${base}/git/${forge}/.insteadOf`,
      form
    ])
  )
  const npmrc = [
    `registry=${base}/npm/`,
    `//${base.replace(/^http:\/\//, '')}/npm/:_authToken=\${${CREDENTIAL_GATEWAY_TOKEN_ENV}}`,
    ''
  ].join('\n')
  return {
    gitConfig,
    npmrcPath: await writeGatewayClientFile('npmrc', npmrc),
    forwarderBase: base
  }
}

/**
 * Points the git this Orca itself runs on a gateway host (worktree creation, restore fetches) at the
 * gateway too, through the loopback forwarder that presents the host's certificate. Only Orca's own
 * git runner gets the rules; the owner's terminals and other children keep their environment. It
 * covers all of this Orca's git, so a gateway host's Orca is a dedicated worker (its own OS user),
 * not someone's daily app, whose github.com/gitlab.com remotes would then go to the credential gateway too.
 * Starts the forwarder too, so agents that outlived a restart of this Orca reach the gateway again.
 * A no-op until a coordinator has set this host's gateway.
 */
export async function applyGatewayGitToHostProcess(): Promise<boolean> {
  const config = await gatewayHostToolConfig()
  setGatewayGitRewrites(config?.gitConfig ?? null)
  if (config) {
    await gatewayForwarderUrl()
  }
  return config !== null
}
