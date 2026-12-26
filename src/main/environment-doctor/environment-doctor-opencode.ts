import type { EnvironmentDoctorCheck } from '../../shared/workspace-setup/environment-doctor/environment-doctor-types'
import { stripCredentialsFromMessage } from '../../shared/git/remotes/git-remote-error'
import {
  check,
  PROBE_TIMEOUT_MS,
  runSafely,
  type EnvironmentDoctorDeps
} from './environment-doctor-check'

const OPENAI_COMPATIBLE_NPM = '@ai-sdk/openai-compatible'
const MAX_LISTED_MODELS = 5

export type OpenCodeLocalModel = {
  providerID: string
  modelID: string
  /** The ID OpenCode sends to the server: the model's `id`, else its config key. */
  apiModelID: string
  baseURL: string
  contextLimit?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads OpenCode 1.x `debug config` (one resolved object); other shapes are skipped. */
export function parseOpenCodeLocalModel(stdout: string): OpenCodeLocalModel | null {
  let config: unknown
  try {
    config = JSON.parse(stdout)
  } catch {
    return null
  }
  if (!isRecord(config) || typeof config.model !== 'string' || !isRecord(config.provider)) {
    return null
  }
  const slash = config.model.indexOf('/')
  if (slash <= 0) {
    return null
  }
  const providerID = config.model.slice(0, slash)
  const modelID = config.model.slice(slash + 1).split('#')[0]
  const provider = config.provider[providerID]
  if (!modelID || !isRecord(provider) || provider.npm !== OPENAI_COMPATIBLE_NPM) {
    return null
  }
  const options = isRecord(provider.options) ? provider.options : {}
  const baseURL = typeof options.baseURL === 'string' ? options.baseURL.trim() : ''
  if (!/^https?:\/\//i.test(baseURL)) {
    return null
  }
  const model = isRecord(provider.models) ? provider.models[modelID] : undefined
  const limit = isRecord(model) && isRecord(model.limit) ? model.limit.context : undefined
  const apiModelID =
    isRecord(model) && typeof model.id === 'string' && model.id ? model.id : modelID
  return {
    providerID,
    modelID,
    apiModelID,
    baseURL: baseURL.replace(/\/+$/, ''),
    ...(typeof limit === 'number' && limit > 0 ? { contextLimit: limit } : {})
  }
}

type ServedModel = { id: string; maxModelLen?: number }

// fetch reports "fetch failed"; the cause carries the useful code (ECONNREFUSED, ENOTFOUND).
function describeFetchError(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') {
    return 'timed out'
  }
  const cause = error instanceof Error ? error.cause : undefined
  if (isRecord(cause) && typeof cause.code === 'string') {
    return cause.code
  }
  return stripCredentialsFromMessage(error instanceof Error ? error.message : String(error))
}

function readServedModels(body: unknown): ServedModel[] | null {
  if (!isRecord(body) || !Array.isArray(body.data)) {
    return null
  }
  return body.data.flatMap((entry): ServedModel[] =>
    isRecord(entry) && typeof entry.id === 'string'
      ? [
          {
            id: entry.id,
            // vLLM adds max_model_len to its model cards; other servers may not.
            ...(typeof entry.max_model_len === 'number' ? { maxModelLen: entry.max_model_len } : {})
          }
        ]
      : []
  )
}

/** Warns when OpenCode's OpenAI-compatible model is not served as configured. */
export async function checkOpenCodeLocalModel(
  worktreePath: string,
  deps: EnvironmentDoctorDeps
): Promise<EnvironmentDoctorCheck[]> {
  const config = await runSafely(deps, 'opencode', ['debug', 'config'], {
    cwd: worktreePath,
    timeoutMs: PROBE_TIMEOUT_MS
  })
  const local = config.code === 0 ? parseOpenCodeLocalModel(config.stdout) : null
  if (!local) {
    return []
  }
  const url = `${local.baseURL}/models`
  const shownURL = stripCredentialsFromMessage(url)
  const model = `${local.providerID}/${local.modelID}`
  const configHint = `provider.${local.providerID} in opencode.json`
  // No credentials: `debug config` masks apiKey, and an older release may print a resolved {env:}/{file:} secret.
  const response = await deps
    .fetchJson(url, { timeoutMs: PROBE_TIMEOUT_MS })
    .catch((error: unknown) => ({ status: 0, body: null, error }))
  if (response.status === 401 || response.status === 403) {
    return [
      check(
        'agents',
        'agent.opencode',
        'warn',
        `Could not check ${model}: ${shownURL} needs an API key (HTTP ${response.status}), and the doctor does not send one.`,
        { remediation: `Check it with an authenticated GET ${shownURL}.` }
      )
    ]
  }
  const served = response.status === 200 ? readServedModels(response.body) : null
  if (!served) {
    const reason =
      'error' in response ? describeFetchError(response.error) : `HTTP ${response.status}`
    return [
      check(
        'agents',
        'agent.opencode',
        'warn',
        `OpenCode uses ${model}, but GET ${shownURL} failed (${reason}).`,
        {
          remediation: `Start the model server, or fix options.baseURL of ${configHint}.`
        }
      )
    ]
  }
  const match = served.find((entry) => entry.id === local.apiModelID)
  if (!match) {
    const listed = served.slice(0, MAX_LISTED_MODELS).map((entry) => entry.id)
    return [
      check(
        'agents',
        'agent.opencode',
        'warn',
        `OpenCode uses ${model}, but ${shownURL} does not list "${local.apiModelID}"${listed.length > 0 ? ` (it lists: ${listed.join(', ')})` : ''}.`,
        { remediation: `Use a served model ID as the model's id (or key) in ${configHint}.` }
      )
    ]
  }
  if (
    match.maxModelLen !== undefined &&
    local.contextLimit !== undefined &&
    match.maxModelLen < local.contextLimit
  ) {
    return [
      check(
        'agents',
        'agent.opencode',
        'warn',
        `OpenCode allows ${local.contextLimit} tokens for ${model}, but the server serves at most ${match.maxModelLen}; longer requests will be rejected.`,
        {
          remediation: `Lower limit.context to ${match.maxModelLen} in ${configHint}, or serve the model with a longer context.`
        }
      )
    ]
  }
  return [
    check('agents', 'agent.opencode', 'pass', `OpenCode's model ${model} is served at ${shownURL}.`)
  ]
}
