import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { z } from 'zod'
import { resolveOpenCodeDatabasePath } from '../../../opencode/accounts/opencode-data-directory'
import { openCodeUserConfigFiles } from '../../../opencode/model-launch/opencode-model-config-files'
import { accountEntry, literalKey, providerAndModel, readAccountFile } from './account-models'
import { knownModelEndpoint, reviewBase } from './model-connection'
import type { ReviewConnection } from './model-review'

const layouts = {
  opencode: {
    app: 'opencode',
    names: ['opencode.json', 'opencode.jsonc'],
    homeFolders: ['.opencode']
  },
  kilo: {
    app: 'kilo',
    names: ['kilo.jsonc', 'kilo.json', 'opencode.jsonc', 'opencode.json'],
    homeFolders: ['.kilocode', '.kilo']
  },
  mimocode: {
    app: 'mimocode',
    names: ['mimocode.json', 'mimocode.jsonc'],
    homeFolders: ['.mimocode']
  }
}

// No project configs, expansion, plugins or merges across files. A custom
// endpoint must supply its own literal key, never an account's saved key.
async function configuredProvider(
  env: Record<string, string>,
  app: keyof typeof layouts,
  provider: string
): Promise<unknown> {
  const prefix = app.toUpperCase()
  const homePath = env.HOME || env.USERPROFILE || homedir()
  for (const path of [
    homePath,
    env[`${prefix}_CONFIG`],
    env[`${prefix}_CONFIG_DIR`],
    env.XDG_CONFIG_HOME
  ]) {
    if (path && !isAbsolute(path)) {
      throw new Error('Relative config path.')
    }
  }
  const files = openCodeUserConfigFiles({ env, homePath, directory: homePath }, layouts[app])
  const configs = await Promise.all(files.map(readAccountFile))
  configs.push(env[`${prefix}_CONFIG_CONTENT`])
  let selected: unknown
  for (const text of configs) {
    if (!text) {
      continue
    }
    const errors: ParseError[] = []
    const parsed: unknown = parseJsonc(text, errors, { allowTrailingComma: true })
    if (errors.length) {
      throw new Error('Invalid provider config.')
    }
    for (const group of ['provider', 'providers']) {
      const next = accountEntry(accountEntry(parsed, group), provider)
      if (next !== undefined) {
        if (selected !== undefined) {
          throw new Error('Ambiguous provider settings.')
        }
        selected = next
      }
    }
  }
  return selected
}

function customConnection(entry: unknown, model: string): ReviewConnection {
  const settings = z
    .object({
      npm: z.enum([
        '@ai-sdk/openai-compatible',
        '@ai-sdk/anthropic',
        '@ai-sdk/google',
        '@ai-sdk/openai'
      ]),
      options: z.strictObject({ baseURL: z.string().min(1), apiKey: z.string() }),
      models: z.record(z.string(), z.object({ id: z.string().optional() })).optional()
    })
    .parse(entry)
  const protocols = {
    '@ai-sdk/openai-compatible': 'chat',
    '@ai-sdk/anthropic': 'messages',
    '@ai-sdk/google': 'gemini',
    '@ai-sdk/openai': 'responses'
  } as const
  const protocol = protocols[settings.npm]
  if (settings.models && !Object.hasOwn(settings.models, model)) {
    throw new Error('Unknown provider model.')
  }
  return {
    key: literalKey(settings.options.apiKey),
    model: settings.models?.[model]?.id ?? model,
    protocol,
    base: reviewBase(protocol, settings.options.baseURL)
  }
}

export async function openCodeConnection(
  agent: 'opencode' | 'opencode2' | 'kilo' | 'mimo-code',
  env: Record<string, string>,
  id: string
): Promise<ReviewConnection> {
  const { provider, model } = providerAndModel(id)
  const app = agent === 'kilo' ? 'kilo' : agent === 'mimo-code' ? 'mimocode' : 'opencode'
  const config = await configuredProvider(env, app, provider)
  if (config !== undefined) {
    return customConnection(config, model)
  }
  const go = provider === 'opencode-go' && app === 'opencode'
  const endpoint = go
    ? { protocol: 'chat' as const, base: 'https://opencode.ai/inference/go/openai/v1' }
    : knownModelEndpoint(provider)
  if (agent === 'opencode2') {
    // V2 migrated /connect into SQLite. Never trust the legacy auth.json.
    const path = resolveOpenCodeDatabasePath(env)
    if (go && path && isAbsolute(path)) {
      const { readOpenCodeGoCredential } =
        await import('../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn')
      const credential = await readOpenCodeGoCredential(path)
      if (credential.status === 'found' && credential.integration === 'opencode-go') {
        return { ...endpoint, key: literalKey(credential.key), model }
      }
    }
    throw new Error('A supported V2 account is required.')
  }
  const dataHome =
    env.XDG_DATA_HOME || join(env.HOME || env.USERPROFILE || homedir(), '.local', 'share')
  // Kilo and MiMo always have a pinned data home. A shell login cannot override it.
  const inline = agent === 'opencode' ? env.OPENCODE_AUTH_CONTENT : undefined
  const auth = inline || (await readAccountFile(join(dataHome, app, 'auth.json')))
  const { key } = z
    .object({ type: z.literal('api'), key: z.string() })
    .parse(accountEntry(JSON.parse(auth ?? '{}'), provider))
  return { ...endpoint, key: literalKey(key), model }
}
