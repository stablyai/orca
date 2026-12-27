import type { AgentSessionAccountKind } from '../../../shared/agent-session/failures/agent-session-availability'
import type { AgentModelCatalogSuccess } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { CLAUDE_AUTH_ENV_VARS } from '../../claude-accounts/runtime-auth/environment'
import {
  isCompleteClaudeModelListing,
  listedModels
} from '../structured/launch/claude-structured-model-catalog'
import { claudeCatalogSignedOut } from './claude-model-catalog-signed-out'
import {
  claudeFastModeSupport,
  wireClaudeModels
} from '../structured/launch/claude-structured-catalog-listing'
import { readClaudeSettingsApplied } from '../structured/launch/claude-structured-session-options'
import { personalClaudeLogin, type ClaudeListingProgram } from './claude-published-models'
import { asPlainRecord } from '#shared/validation/plain-record'

export function readClaudeCatalogObservation(
  replies: ReadonlyMap<string, unknown>,
  env: Readonly<Record<string, string>>,
  account: AgentSessionAccountKind,
  program?: ClaudeListingProgram
): AgentModelCatalogSuccess {
  const listing = replies.get('orca-model-discovery')
  const models = listedModels(listing)
  const settings = replies.get('orca-model-settings')
  const applied = asPlainRecord(asPlainRecord(settings)?.applied)
  const configured =
    applied &&
    ['model', 'effort'].every((key) => applied[key] == null || typeof applied[key] === 'string')
      ? (readClaudeSettingsApplied(settings) ?? undefined)
      : undefined
  if (models.length === 0) {
    throw new Error('claude listed no models')
  }
  const fastModeSupport = claudeFastModeSupport(models)
  const usesKeychain =
    process.platform === 'darwin' && !CLAUDE_AUTH_ENV_VARS.some((key) => env[key])
  const accountKnown =
    asPlainRecord(asPlainRecord(replies.get('orca-signin-discovery'))?.account) !== null &&
    asPlainRecord(asPlainRecord(settings)?.effective) !== null
  const personalLogin = program
    ? personalClaudeLogin(listing, replies.get('orca-signin-discovery'), settings, env, program)
    : undefined
  return {
    models: wireClaudeModels(models),
    origin: 'probe',
    complete: isCompleteClaudeModelListing(listing) && configured !== undefined && accountKnown,
    accountKnown,
    ...(usesKeychain ? { canPersistVerification: false } : {}),
    ...(fastModeSupport ? { fastModeSupport } : {}),
    ...(configured ? { configured } : {}),
    ...(personalLogin ? { observedLogin: personalLogin } : {}),
    ...(claudeCatalogSignedOut(replies.get('orca-signin-discovery'), settings, env)
      ? { unavailable: { reason: 'notSignedIn', account } }
      : {})
  }
}
