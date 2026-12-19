import type { AgentSessionAccountKind } from '../../../shared/agent-session/failures/agent-session-availability'
import type { AgentModelCatalogSuccess } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { CLAUDE_AUTH_ENV_VARS } from '../../claude-accounts/runtime-auth/environment'
import {
  isCompleteClaudeModelListing,
  listedModels,
  record,
  withConfiguredWindowModel
} from '../structured/launch/claude-structured-model-catalog'
import { claudeCatalogSignedOut } from './claude-model-catalog-signed-out'
import {
  claudeFastModeSupport,
  wireClaudeModels
} from '../structured/launch/claude-structured-catalog-listing'
import { readClaudeSettingsApplied } from '../structured/launch/claude-structured-session-options'

export function readClaudeCatalogObservation(
  replies: ReadonlyMap<string, unknown>,
  env: Readonly<Record<string, string>>,
  account: AgentSessionAccountKind,
  explicitModel?: string
): AgentModelCatalogSuccess {
  const listing = replies.get('orca-model-discovery')
  const rawModels = listedModels(listing)
  const settings = replies.get('orca-model-settings')
  const applied = record(record(settings)?.applied)
  const configured =
    applied &&
    ['model', 'effort'].every((key) => applied[key] == null || typeof applied[key] === 'string')
      ? (readClaudeSettingsApplied(settings, { explicitModel, env }) ?? undefined)
      : undefined
  if (rawModels.length === 0) {
    throw new Error('claude listed no models')
  }
  const models = withConfiguredWindowModel(rawModels, configured?.model)
  const fastModeSupport = claudeFastModeSupport(models)
  const usesKeychain =
    process.platform === 'darwin' && !CLAUDE_AUTH_ENV_VARS.some((key) => env[key])
  return {
    models: wireClaudeModels(models),
    origin: 'probe',
    complete: isCompleteClaudeModelListing(listing) && configured !== undefined,
    accountKnown:
      record(record(replies.get('orca-signin-discovery'))?.account) !== null &&
      record(record(settings)?.effective) !== null,
    ...(usesKeychain ? { canPersistVerification: false } : {}),
    ...(fastModeSupport ? { fastModeSupport } : {}),
    ...(configured ? { configured } : {}),
    ...(claudeCatalogSignedOut(replies.get('orca-signin-discovery'), settings, env)
      ? { unavailable: { reason: 'notSignedIn', account } }
      : {})
  }
}
