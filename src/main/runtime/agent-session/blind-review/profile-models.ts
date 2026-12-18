import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { z } from 'zod'
import { accountEntry, literalKey, providerAndModel, readAccountFile } from './account-models'
import { knownModelEndpoint, reviewBase, scopedModelConnection } from './model-connection'
import type { ReviewConnection } from './model-review'

type Env = Readonly<Record<string, string>>

function apiConnection(
  provider: string,
  model: string,
  apiKey: string,
  base?: string
): ReviewConnection {
  const endpoint = knownModelEndpoint(provider === 'gemini' ? 'google' : provider)
  return {
    protocol: endpoint.protocol,
    key: literalKey(apiKey),
    model,
    base: reviewBase(endpoint.protocol, base ?? endpoint.base)
  }
}

export async function accountProfileConnection(
  agent: 'qwen-code' | 'gemini' | 'dsh' | 'hermes' | 'mistral-vibe',
  home: string,
  model: string
): Promise<ReviewConnection> {
  if (agent === 'qwen-code' || agent === 'gemini') {
    const file = join(home, 'settings.json')
    const settings: unknown = JSON.parse((await readAccountFile(file)) ?? '{}')
    const auth = accountEntry(accountEntry(settings, 'security'), 'auth')
    if (agent === 'qwen-code') {
      const selected = z
        .object({
          selectedType: z.enum(['openai', 'anthropic', 'gemini']),
          apiKey: z.string(),
          baseUrl: z.string().optional()
        })
        .parse(auth)
      const id = accountEntry(accountEntry(settings, 'model'), 'name')
      if (id !== model || accountEntry(settings, 'modelProviders')) {
        throw new Error('Ambiguous Qwen model selection.')
      }
      return apiConnection(selected.selectedType, model, selected.apiKey, selected.baseUrl)
    }
    if (accountEntry(auth, 'selectedType') !== 'gemini-api-key') {
      throw new Error('No Gemini API key selected.')
    }
  }
  // Read the account's own dotenv file only. No project discovery, shell
  // substitution or merging values across profiles.
  const env = z
    .record(z.string(), z.string())
    .parse(parseEnv((await readAccountFile(join(home, '.env'))) ?? ''))
  const required = {
    gemini: 'GEMINI_API_KEY',
    dsh: 'DEEPSEEK_API_KEY',
    'mistral-vibe': 'MISTRAL_API_KEY',
    hermes: undefined
  }[agent]
  const connection = scopedModelConnection(agent, env, model)
  if (!connection || (required && !env[required])) {
    throw new Error('No unambiguous model in this account.')
  }
  literalKey(connection.key)
  return connection
}

export async function terminalProfileConnection(
  agent: 'continue' | 'openclaw' | 'mistral-vibe',
  env: Env,
  id: string
): Promise<ReviewConnection> {
  const home = env.HOME || env.USERPROFILE || homedir()
  if (agent === 'mistral-vibe') {
    return accountProfileConnection(agent, env.VIBE_HOME || join(home, '.vibe'), id)
  }
  if (agent === 'continue') {
    const file = join(env.CONTINUE_GLOBAL_DIR || join(home, '.continue'), 'config.yaml')
    const { parseDocument } = await import('yaml')
    const config = parseDocument((await readAccountFile(file)) ?? '', {
      schema: 'core',
      logLevel: 'silent'
    })
    if (config.errors.length || config.warnings.length) {
      throw new Error('Invalid Continue profile.')
    }
    const models = accountEntry(config.toJS({ maxAliasCount: 0 }), 'models')
    const matched = z
      .array(
        z.object({
          model: z.string(),
          provider: z.string(),
          apiKey: z.string().optional(),
          apiBase: z.string().optional()
        })
      )
      .parse(models)
      .filter((entry) => entry.model === id)
    const [entry] = matched
    if (!entry?.apiKey || matched.length !== 1) {
      throw new Error('Ambiguous Continue provider.')
    }
    return apiConnection(entry.provider, id, entry.apiKey, entry.apiBase)
  }
  const file =
    env.OPENCLAW_CONFIG_PATH ||
    join(env.OPENCLAW_STATE_DIR || join(home, '.openclaw'), 'openclaw.json')
  const config: unknown = JSON.parse((await readAccountFile(file)) ?? '{}')
  const { provider, model } = providerAndModel(id)
  const service = accountEntry(accountEntry(accountEntry(config, 'models'), 'providers'), provider)
  const selected = z
    .object({
      api: z.enum([
        'openai-completions',
        'openai-responses',
        'anthropic-messages',
        'google-generative-ai'
      ]),
      apiKey: z.string(),
      baseUrl: z.string(),
      models: z.array(z.object({ id: z.string(), api: z.never().optional() }))
    })
    .parse(service)
  if (selected.models.filter((entry) => entry.id === model).length !== 1) {
    throw new Error('Unknown OpenClaw model.')
  }
  const protocols = {
    'openai-completions': 'chat',
    'openai-responses': 'responses',
    'anthropic-messages': 'messages',
    'google-generative-ai': 'gemini'
  } as const
  const protocol = protocols[selected.api]
  return {
    protocol,
    key: literalKey(selected.apiKey),
    model,
    base: reviewBase(protocol, selected.baseUrl)
  }
}
