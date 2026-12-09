import { lstat, open, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { stageCredentialFile } from '../../../credentials/credential-file-io'
import {
  CLAUDE_GATEWAY_LAUNCH_SETTINGS,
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
import { checkGrantDirectory } from './worker-account-grant-directory'
import { OrchestrationError } from '../orchestration-error'
import { prepareWorkerClaudeHome } from './worker-claude-home-setup'
import { linkGatewayCodexHistory } from './worker-gateway-codex-history'
import { gatewayForwarderUrl } from '../../../credential-gateway/credential-gateway-host-forwarder'
import { adoptLegacyGatewayDir } from '../../../credential-gateway/credential-gateway-legacy-dir'
import { CREDENTIAL_GATEWAY_TOKEN_ENV } from '../../../credential-gateway/credential-gateway-env'
import { CREDENTIAL_GATEWAY_CODEX_DIR } from '../../../codex/configuration/homes/codex-credential-gateway-home'

/**
 * Logins a paired coordinator hands this host, one file per grant, private to this user and
 * outside every worktree. A restarted host relaunches its workers from them. Values are never
 * logged and never leave this directory except into the one launch that names them.
 */
const GRANTS_DIR = 'worker-account-grants'

function grantsRoot(userDataPath: string): string {
  return join(userDataPath, GRANTS_DIR)
}

const GRANT_ID = /^[a-z0-9-]{8,64}$/

function peerPathComponent(peer: string): string {
  const component = encodeURIComponent(peer)
  if (!component || component.endsWith('.') || component.length > 255) {
    throw new Error('Invalid worker account grant peer.')
  }
  return component
}

/** A paired coordinator's own folders; one coordinator never reads another's logins or transcripts. */
function peerRoot(userDataPath: string, peer: string): string {
  return join(grantsRoot(userDataPath), 'peers', peerPathComponent(peer))
}

/** One Claude folder for every Claude account a coordinator grants here: the token picks the
 *  account, and the shared transcripts let a worker resume after it moves to another account. */
export async function workerClaudeHome(userDataPath: string, peer: string): Promise<string> {
  const home = join(peerRoot(userDataPath, peer), 'claude-home')
  await checkGrantDirectory(userDataPath, home, true)
  return home
}

/** A Codex home with no login, whose model calls all go to the coordinator's gateway. */
export async function workerGatewayCodexHome(userDataPath: string, peer: string): Promise<string> {
  const root = peerRoot(userDataPath, peer)
  await checkGrantDirectory(userDataPath, root)
  const dir = await adoptLegacyGatewayDir(root, 'codex-relay', CREDENTIAL_GATEWAY_CODEX_DIR)
  const home = join(dir, 'home')
  await checkGrantDirectory(userDataPath, home, true)
  return home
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
  await stageCredentialFile(join(home, 'config.toml'), config, { requirePrivateWindowsFile: true })
  await linkGatewayCodexHistory(home)
}

/** Grants live under their coordinator, so two coordinators can never collide on one id. */
export function peerGrantsDir(userDataPath: string, peer: string): string {
  return join(peerRoot(userDataPath, peer), 'grants')
}

function grantFile(userDataPath: string, peer: string, grantId: string): string {
  if (!GRANT_ID.test(grantId)) {
    throw new Error('Invalid worker account grant id.')
  }
  return join(peerGrantsDir(userDataPath, peer), `${grantId}.json`)
}

export async function removeStoredGrant(
  userDataPath: string,
  peer: string,
  grantId: string
): Promise<boolean> {
  const file = grantFile(userDataPath, peer, grantId)
  try {
    await checkGrantDirectory(userDataPath, dirname(file))
    await rm(file)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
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
    const peer = decodeURIComponent(match[2])
    return peerPathComponent(peer) === match[2] ? { grantId: match[1], peer } : null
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
  /** Scoped gateway token, or a legacy provider token read only for deletion. */
  token?: string
  /** Set for a gateway launch: the coordinator's gateway the agent sends its model calls to. */
  gatewayUrl?: string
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
  const gatewayUrl = gatewayLaunchUrl(credential)
  if (!gatewayUrl?.startsWith('https://') || !('token' in credential)) {
    throw new OrchestrationError(
      'capability_unsupported',
      'This host accepts only HTTPS credential gateway grants. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const file = grantFile(userDataPath, peer, params.grantId)
  return inGrantOrder(file, async () => {
    await checkGrantDirectory(userDataPath, dirname(file), true)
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
    const stored: StoredGrant = {
      grantId: params.grantId,
      peer,
      agent: params.agent,
      accountId: params.accountId,
      ...(params.label ? { label: params.label } : {}),
      token: credential.token,
      gatewayUrl
    }
    await prepareWorkerClaudeHome(await workerClaudeHome(userDataPath, peer))
    await stageCredentialFile(file, JSON.stringify(stored), {
      durable: true,
      requirePrivateWindowsFile: true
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
    const file = grantFile(userDataPath, peer, grantId)
    await checkGrantDirectory(userDataPath, dirname(file))
    const entry = await lstat(file)
    if (!entry.isFile() || entry.nlink !== 1) {
      return null
    }
    const handle = await open(file, 'r')
    let raw: string
    try {
      const current = await handle.stat()
      if (
        current.dev !== entry.dev ||
        current.ino !== entry.ino ||
        current.size > 16_384 ||
        (process.getuid && (current.uid !== process.getuid() || (current.mode & 0o077) !== 0))
      ) {
        return null
      }
      raw = await handle.readFile('utf8')
    } finally {
      await handle.close()
    }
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
  if (
    !stored?.gatewayUrl?.startsWith('https://') ||
    stored.agent !== ref.agent ||
    stored.accountId !== ref.accountId
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'The account this worker was given is not on this computer. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const marker = grantMarker(peer, stored.grantId)
  const gatewayUrl = (await gatewayForwarderUrl(stored.gatewayUrl)) ?? stored.gatewayUrl
  if (stored.agent === 'claude') {
    return {
      [CLAUDE_LAUNCH_ACCOUNT_PIN_ENV]: await workerClaudeHome(userDataPath, peer),
      [LAUNCH_ACCOUNT_GRANT_ENV]: marker,
      ANTHROPIC_BASE_URL: `${gatewayUrl}/anthropic`,
      ...CLAUDE_GATEWAY_LAUNCH_SETTINGS
    }
  }
  const codexHome = await workerGatewayCodexHome(userDataPath, peer)
  await writeGatewayCodexConfig(codexHome, gatewayUrl)
  return {
    [CODEX_LAUNCH_ACCOUNT_PIN_ENV]: codexHome,
    [LAUNCH_ACCOUNT_GRANT_ENV]: marker
  }
}

/**
 * Deletes a coordinator's own grants here: all of them (unjoined, trust lowered) or those of one
 * account. Requests from running workers are revoked at the issuing gateway.
 */
export async function revokeWorkerAccountGrants(
  userDataPath: string,
  peer: string,
  filter: { accountId?: string }
): Promise<string[]> {
  let names: string[]
  try {
    const dir = peerGrantsDir(userDataPath, peer)
    await checkGrantDirectory(userDataPath, dir)
    names = await readdir(dir)
  } catch {
    return []
  }
  const revoked: string[] = []
  for (const name of names.filter((entry) => entry.endsWith('.json'))) {
    const grantId = name.slice(0, -'.json'.length)
    if (!GRANT_ID.test(grantId)) {
      continue
    }
    const stored = await readStoredGrant(userDataPath, peer, grantId)
    if (
      (!filter.accountId || stored?.accountId === filter.accountId) &&
      (await removeStoredGrant(userDataPath, peer, grantId))
    ) {
      revoked.push(grantId)
    }
  }
  return revoked
}
