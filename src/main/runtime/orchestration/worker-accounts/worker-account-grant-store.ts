import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { stageCredentialFile } from '../../../credentials/credential-file-io'
import {
  CLAUDE_LAUNCH_ACCOUNT_PIN_ENV,
  CODEX_LAUNCH_ACCOUNT_PIN_ENV,
  LAUNCH_ACCOUNT_GRANT_ENV
} from '../../../../shared/agent-accounts/launch-account-pin'
import {
  credentialFitsAgent,
  gatewayLaunchUrl,
  type AccountGrantPutParamsValue,
  type WorkerAccountGrantRefValue
} from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import { OrchestrationError } from '../orchestration-error'
import { prepareWorkerClaudeHome } from './worker-claude-home-setup'
import { gatewayForwarderUrl } from '../../../credential-gateway/credential-gateway-host-forwarder'
import { adoptLegacyGatewayDir } from '../../../credential-gateway/credential-gateway-legacy-dir'
import { CREDENTIAL_GATEWAY_TOKEN_ENV } from '../../../credential-gateway/credential-gateway-env'

/**
 * Logins a paired coordinator hands this host, one file per grant, private to this user and
 * outside every worktree. A restarted host relaunches its workers from them. Values are never
 * logged and never leave this directory except into the one launch that names them.
 */
const GRANTS_DIR = 'worker-account-grants'

function grantsRoot(userDataPath: string): string {
  return join(userDataPath, GRANTS_DIR)
}

/** A paired coordinator's own folders; one coordinator never reads another's logins or transcripts. */
function peerRoot(userDataPath: string, peer: string): string {
  return join(grantsRoot(userDataPath), 'peers', encodeURIComponent(peer))
}

/** One Claude folder for every Claude account a coordinator grants here: the token picks the
 *  account, and the shared transcripts let a worker resume after it moves to another account. */
export function workerClaudeHome(userDataPath: string, peer: string): string {
  return join(peerRoot(userDataPath, peer), 'claude-home')
}

/** A Codex home with no login, whose model calls all go to the coordinator's gateway. */
export async function workerGatewayCodexHome(userDataPath: string, peer: string): Promise<string> {
  const dir = await adoptLegacyGatewayDir(
    peerRoot(userDataPath, peer),
    'codex-relay',
    'codex-credential-gateway'
  )
  return join(dir, 'home')
}

/** The env var a gateway Codex sends as its provider key: the launch's gateway token. */
export const GATEWAY_CODEX_TOKEN_ENV = CREDENTIAL_GATEWAY_TOKEN_ENV

/**
 * Everything a gateway Codex needs so it calls nothing but the credential gateway: its ChatGPT traffic, the
 * update check, analytics and the curated-plugin sync (a git clone) are the calls it makes on its own.
 */
async function writeGatewayCodexConfig(home: string, gatewayUrl: string): Promise<void> {
  const config = [
    'model_provider = "orca-credential-gateway"',
    `chatgpt_base_url = "${gatewayUrl}/chatgpt"`,
    'check_for_update_on_startup = false',
    '[analytics]',
    'enabled = false',
    '[features]',
    'plugins = false',
    '[model_providers.orca-credential-gateway]',
    'name = "Orca credential gateway"',
    `base_url = "${gatewayUrl}/chatgpt/codex"`,
    'wire_api = "responses"',
    `env_key = "${GATEWAY_CODEX_TOKEN_ENV}"`,
    'requires_openai_auth = false',
    ''
  ].join('\n')
  await mkdir(home, { recursive: true, mode: 0o700 })
  await writeFile(join(home, 'config.toml'), config, { mode: 0o600 })
}

/** A Codex login lives in its home's auth.json, so each granted Codex account has its own home. */
export function workerCodexHome(userDataPath: string, peer: string, accountId: string): string {
  return join(peerRoot(userDataPath, peer), 'codex', encodeURIComponent(accountId), 'home')
}

/** Grants live under their coordinator, so two coordinators can never collide on one id. */
export function peerGrantsDir(userDataPath: string, peer: string): string {
  return join(peerRoot(userDataPath, peer), 'grants')
}

export function grantFile(userDataPath: string, peer: string, grantId: string): string {
  return join(peerGrantsDir(userDataPath, peer), `${grantId}.json`)
}

/** The launch env's grant marker: the id and its coordinator, never the login itself. */
export function grantMarker(peer: string, grantId: string): string {
  return `${grantId}@${encodeURIComponent(peer)}`
}

export function parseGrantMarker(marker: string): { peer: string; grantId: string } | null {
  const match = /^([a-z0-9-]{8,64})@([A-Za-z0-9%._~-]{1,512})$/.exec(marker)
  if (!match) {
    return null
  }
  try {
    return { grantId: match[1], peer: decodeURIComponent(match[2]) }
  } catch {
    return null
  }
}

export function grantsPeersDir(userDataPath: string): string {
  return join(grantsRoot(userDataPath), 'peers')
}

export type StoredGrant = {
  grantId: string
  /** The paired coordinator that put it; only that coordinator's starts launch on it. */
  peer: string
  agent: AccountGrantPutParamsValue['agent']
  accountId: string
  label?: string
  /** A Claude setup token, or a gateway launch token. */
  token?: string
  /** Set for a gateway launch: the coordinator's gateway the agent sends its model calls to. */
  gatewayUrl?: string
  /** Codex only: the coordinator's lease generation this login was handed out under. */
  epoch?: number
}

export async function putWorkerAccountGrant(
  userDataPath: string,
  params: AccountGrantPutParamsValue,
  peer: string
): Promise<{ grantId: string }> {
  const { credential } = params
  if (!credentialFitsAgent(params.agent, credential)) {
    throw new OrchestrationError(
      'invalid_argument',
      `A ${credential.kind} login cannot run ${params.agent}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (credential.kind === 'codex-auth-lease') {
    // Until the coordinator's checkout lease and epoch exist, a Codex login here could refresh twice.
    throw new OrchestrationError(
      'capability_unsupported',
      'This computer does not take Codex logins from a paired Orca yet. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const file = grantFile(userDataPath, peer, params.grantId)
  return inGrantOrder(file, async () => {
    const existing = await readStoredGrant(userDataPath, peer, params.grantId)
    if (existing) {
      // Installed once: a retried start re-puts the same login, which stays as it was; anything
      // else under that id is refused. A new login is a new grant.
      if (existing.agent !== params.agent || existing.accountId !== params.accountId) {
        throw new OrchestrationError(
          'invalid_argument',
          `Grant ${params.grantId} already exists. No effects were applied.`,
          { effectsApplied: false }
        )
      }
      return { grantId: params.grantId }
    }
    const gatewayUrl = gatewayLaunchUrl(credential)
    const stored: StoredGrant = {
      grantId: params.grantId,
      peer,
      agent: params.agent,
      accountId: params.accountId,
      ...(params.label ? { label: params.label } : {}),
      token: credential.token,
      ...(gatewayUrl ? { gatewayUrl } : {})
    }
    await prepareWorkerClaudeHome(workerClaudeHome(userDataPath, peer))
    await stageCredentialFile(file, JSON.stringify(stored), {
      createDirectory: true,
      durable: true
    })
    return { grantId: params.grantId }
  })
}

const grantWrites = new Map<string, Promise<unknown>>()

/** One put per grant file at a time, so two concurrent first puts cannot both install. */
function inGrantOrder<T>(file: string, run: () => Promise<T>): Promise<T> {
  const next = (grantWrites.get(file) ?? Promise.resolve()).catch(() => undefined).then(run)
  grantWrites.set(file, next)
  void next
    .finally(() => {
      if (grantWrites.get(file) === next) {
        grantWrites.delete(file)
      }
    })
    .catch(() => undefined)
  return next
}

export async function readStoredGrant(
  userDataPath: string,
  peer: string,
  grantId: string
): Promise<StoredGrant | null> {
  try {
    const raw = await readFile(grantFile(userDataPath, peer, grantId), 'utf8')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written only by putWorkerAccountGrant in this private directory; its peer is checked here.
    const { relayUrl, ...stored } = JSON.parse(raw) as StoredGrant & { relayUrl?: unknown }
    if (stored.peer !== peer || stored.grantId !== grantId) {
      return null
    }
    // A grant put before the rename to credential gateway kept its address as relayUrl.
    return typeof relayUrl === 'string' && !stored.gatewayUrl
      ? { ...stored, gatewayUrl: relayUrl }
      : stored
  } catch {
    return null
  }
}

/** The env that runs one launch on a granted account; refused rather than run on another one. */
export async function workerAccountGrantLaunchEnv(
  userDataPath: string,
  ref: WorkerAccountGrantRefValue,
  peer: string
): Promise<Record<string, string>> {
  const stored = await readStoredGrant(userDataPath, peer, ref.grantId)
  if (!stored || stored.agent !== ref.agent || stored.accountId !== ref.accountId) {
    throw new OrchestrationError(
      'invalid_argument',
      'The account this worker was given is not on this computer. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const marker = grantMarker(peer, stored.grantId)
  if (stored.gatewayUrl) {
    // With a client certificate on this host its agents go through the loopback forwarder.
    const gatewayUrl = (await gatewayForwarderUrl()) ?? stored.gatewayUrl
    const codexHome =
      stored.agent === 'codex' ? await workerGatewayCodexHome(userDataPath, peer) : ''
    if (stored.agent === 'codex') {
      await writeGatewayCodexConfig(codexHome, gatewayUrl)
    }
    return stored.agent === 'claude'
      ? {
          [CLAUDE_LAUNCH_ACCOUNT_PIN_ENV]: workerClaudeHome(userDataPath, peer),
          [LAUNCH_ACCOUNT_GRANT_ENV]: marker,
          ANTHROPIC_BASE_URL: `${gatewayUrl}/anthropic`,
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          // Without it Claude fetches its plugin marketplace from downloads.claude.ai on its own.
          CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
          DISABLE_AUTOUPDATER: '1'
        }
      : {
          [CODEX_LAUNCH_ACCOUNT_PIN_ENV]: codexHome,
          [LAUNCH_ACCOUNT_GRANT_ENV]: marker
        }
  }
  if (stored.agent === 'claude') {
    return {
      [CLAUDE_LAUNCH_ACCOUNT_PIN_ENV]: workerClaudeHome(userDataPath, peer),
      [LAUNCH_ACCOUNT_GRANT_ENV]: marker
    }
  }
  return { [CODEX_LAUNCH_ACCOUNT_PIN_ENV]: workerCodexHome(userDataPath, peer, stored.accountId) }
}

/**
 * Deletes a coordinator's own grants here: all of them (unjoined, trust lowered) or those of one
 * account (its login removed or rotated). Running workers keep the login until they stop; revoke
 * the token at its provider to end it at once.
 */
export async function revokeWorkerAccountGrants(
  userDataPath: string,
  peer: string,
  filter: { accountId?: string }
): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(peerGrantsDir(userDataPath, peer))
  } catch {
    return []
  }
  const revoked: string[] = []
  for (const name of names.filter((entry) => entry.endsWith('.json'))) {
    const grantId = name.slice(0, -'.json'.length)
    const stored = await readStoredGrant(userDataPath, peer, grantId)
    if (stored && (!filter.accountId || stored.accountId === filter.accountId)) {
      await rm(grantFile(userDataPath, peer, grantId), { force: true })
      revoked.push(grantId)
    }
  }
  return revoked
}
