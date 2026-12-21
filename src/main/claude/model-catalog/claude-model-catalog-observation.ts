import type { AgentModelCatalogProgress } from '../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import { readClaudeControlResponses } from '../sdk-transport/claude-control-responses'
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

export function readClaudeCatalogObservation(
  replies: ReadonlyMap<string, unknown>,
  env: Readonly<Record<string, string>>,
  account: AgentSessionAccountKind
): AgentModelCatalogSuccess {
  // Some compatible CLIs only include their picker in the initialize response.
  const listing = replies.get('orca-model-discovery') ?? replies.get('orca-signin-discovery')
  const models = listedModels(listing)
  const settings = replies.get('orca-model-settings')
  const applied = record(record(settings)?.applied)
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

export function claudeCatalogProgress(
  env: Readonly<Record<string, string>>,
  account: AgentSessionAccountKind,
  publish?: AgentModelCatalogProgress
) {
  const requests = ['orca-model-discovery', 'orca-model-settings', 'orca-signin-discovery']
  const settled = new Set<string>()
  const replies = new Map<string, unknown>()
  let incomplete: string[] = []
  return {
    onOutput: (chunk: string) => {
      const lines = chunk.split('\n')
      incomplete.push(lines[0])
      if (lines.length === 1) {
        return
      }
      const stdout = [incomplete.join(''), ...lines.slice(1, -1)].join('\n')
      incomplete = [lines.at(-1)!]
      const previous = settled.size
      for (const [id, value] of readClaudeControlResponses(stdout, (id) => {
        if (requests.includes(id)) {
          settled.add(id)
        }
      })) {
        if (requests.includes(id)) {
          replies.set(id, value)
        }
      }
      if (settled.size > previous && listedModels(replies.get('orca-model-discovery')).length > 0) {
        const observation = readClaudeCatalogObservation(replies, env, account)
        publish?.(observation, observation.accountKnown)
      }
    },
    completeOutput: () => requests.every((id) => settled.has(id))
  }
}
