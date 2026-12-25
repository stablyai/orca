import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../../claude-accounts/sign-in/claude-account-folder'
import type { AgentSessionAccountKind } from '../../../shared/agent-session/failures/agent-session-availability'
import type { AgentModelCatalogSuccess } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { CLAUDE_AUTH_ENV_VARS } from '../../claude-accounts/runtime-auth/environment'
import {
  isCompleteClaudeModelListing,
  listedModels,
  record
} from '../structured/launch/claude-structured-model-catalog'
import { claudeCatalogSignedOut } from './claude-model-catalog-signed-out'
import {
  claudeFastModeSupport,
  wireClaudeModels
} from '../structured/launch/claude-structured-catalog-listing'
import { readClaudeSettingsApplied } from '../structured/launch/claude-structured-session-options'

const ACCOUNT_FACTS = ['env', 'apiKeyHelper', 'ANTHROPIC_BASE_URL', ...CLAUDE_AUTH_ENV_VARS]

/** Of an object, digests only the facts that pick Claude's gateway or credential. */
function claudeSetupDigest(facts: object): string {
  return createHash('sha256').update(JSON.stringify(facts, ACCOUNT_FACTS)).digest('base64url')
}

const MAX_WRAPPER_BYTES = 1024 * 1024

/** A wrapper's text may name a gateway; Claude's own, far larger, program changes every update. */
const wrapperText = async (path: string): Promise<string | null> =>
  (await stat(path)).size <= MAX_WRAPPER_BYTES ? readFile(path, 'utf8') : null

export async function claudeCheckSetup(
  launch: readonly string[],
  env: Record<string, string>
): Promise<Record<string, string>> {
  const texts = await Promise.all(launch.map((path) => wrapperText(path).catch(() => null)))
  const login = await claudeStateFileAsync(env.CLAUDE_CONFIG_DIR).then(readClaudeFolderLoginAsync)
  return {
    command: claudeSetupDigest(texts),
    env: claudeSetupDigest(env),
    ...(login ? { login: claudeSetupDigest([login.email, login.organizationUuid]) } : {})
  }
}

export function readClaudeCatalogObservation(
  replies: ReadonlyMap<string, unknown>,
  env: Readonly<Record<string, string>>,
  account: AgentSessionAccountKind,
  setup: Record<string, string> = {}
): AgentModelCatalogSuccess {
  const listing = replies.get('orca-model-discovery')
  const models = listedModels(listing)
  const settings = replies.get('orca-model-settings')
  const applied = record(record(settings)?.applied)
  const configured =
    applied &&
    ['model', 'effort'].every((key) => applied[key] == null || typeof applied[key] === 'string')
      ? (readClaudeSettingsApplied(settings) ?? undefined)
      : undefined
  const effective = record(record(settings)?.effective)
  const accountKnown =
    record(record(replies.get('orca-signin-discovery'))?.account) !== null && effective !== null
  if (models.length === 0) {
    throw new Error('claude listed no models')
  }
  const fastModeSupport = claudeFastModeSupport(models)
  const usesKeychain =
    process.platform === 'darwin' && !CLAUDE_AUTH_ENV_VARS.some((key) => env[key])
  return {
    models: wireClaudeModels(models),
    origin: 'probe',
    complete: isCompleteClaudeModelListing(listing) && configured !== undefined && accountKnown,
    accountKnown,
    setup: { ...setup, ...(effective ? { settings: claudeSetupDigest(effective) } : {}) },
    ...(usesKeychain ? { canPersistVerification: false } : {}),
    ...(fastModeSupport ? { fastModeSupport } : {}),
    ...(configured ? { configured } : {}),
    ...(claudeCatalogSignedOut(replies.get('orca-signin-discovery'), settings, env)
      ? { unavailable: { reason: 'notSignedIn', account } }
      : {})
  }
}
