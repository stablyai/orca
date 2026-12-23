import { open } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { z } from 'zod'
import {
  BLIND_REVIEW_BYTES,
  BLIND_REVIEW_TIMEOUT_MS
} from '../../../../shared/rpc-contract/agent-blind-review-params'
import { resolveKimiCodeRuntimeAuth } from '../../../kimi/kimi-code-runtime-auth'
import { knownModelEndpoint, reviewBase } from './model-connection'
import type { ReviewConnection } from './model-review'

// Never search upwards from a project, expand variables or run key commands.
export async function readAccountFile(file: string): Promise<string | undefined> {
  if (!isAbsolute(file)) {
    throw new Error('Missing absolute account directory.')
  }
  const handle = await open(file, 'r').catch((error: unknown) => {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  })
  if (!handle) {
    return undefined
  }
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > BLIND_REVIEW_BYTES) {
      throw new Error('Invalid account file.')
    }
    const bytes = Buffer.alloc(info.size + 1)
    const { bytesRead } = await handle.read(bytes)
    if (bytesRead !== info.size) {
      throw new Error('Account changed during review.')
    }
    return bytes.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

export function providerAndModel(value: string) {
  const separator = value.indexOf('/')
  if (separator < 1 || separator === value.length - 1) {
    throw new Error('Expected a provider and model.')
  }
  return { provider: value.slice(0, separator), model: value.slice(separator + 1) }
}

export function accountEntry(record: unknown, name: string): unknown {
  return record && typeof record === 'object'
    ? Object.getOwnPropertyDescriptor(record, name)?.value
    : undefined
}

export function literalKey(value: string): string {
  if (!value || /^[!$]/.test(value) || /[{}\s]/.test(value)) {
    throw new Error('A literal provider key is required.')
  }
  return value
}

export async function piConnection(home: string, id: string): Promise<ReviewConnection> {
  const { provider, model } = providerAndModel(id)
  const overrides = await readAccountFile(join(home, 'models.json'))
  if (overrides && accountEntry(accountEntry(JSON.parse(overrides), 'providers'), provider)) {
    throw new Error('Custom Pi models require a scoped connection.')
  }
  const auth: unknown = JSON.parse((await readAccountFile(join(home, 'auth.json'))) ?? '{}')
  const { key } = z
    .object({ type: z.literal('api_key'), key: z.string() })
    .parse(accountEntry(auth, provider))
  return { ...knownModelEndpoint(provider), key: literalKey(key), model }
}

async function kimiGrant(home: string, text: string): Promise<string> {
  const { tokenName } = resolveKimiCodeRuntimeAuth(text, {})
  if (tokenName !== 'kimi-code') {
    throw new Error('Custom Kimi OAuth endpoint.')
  }
  const credentials = await readAccountFile(join(home, 'credentials', `${tokenName}.json`))
  const token = z
    .object({ access_token: z.string(), expires_at: z.number() })
    .parse(JSON.parse(credentials ?? '{}'))
  if (token.expires_at * 1000 <= Date.now() + BLIND_REVIEW_TIMEOUT_MS) {
    throw new Error('Kimi sign-in required.')
  }
  return literalKey(token.access_token)
}

export async function kimiConnection(
  home: string,
  id: string,
  env: Readonly<Record<string, string>>
): Promise<ReviewConnection> {
  const text = (await readAccountFile(join(home, 'config.toml'))) ?? ''
  const config = parseToml(text)
  const { model, provider } = z
    .object({ model: z.string(), provider: z.string() })
    .parse(accountEntry(config.models, id))
  const selected = z
    .object({
      type: z.enum(['kimi', 'openai', 'openai_responses', 'anthropic', 'google-genai']),
      base_url: z.string().optional(),
      api_key: z.string().optional(),
      api_key_env: z.never().optional(),
      env: z.never().optional(),
      oauth: z.unknown().optional()
    })
    .parse(accountEntry(config.providers, provider))

  if (provider === 'managed:kimi-code') {
    const base = 'https://api.kimi.com/coding/v1'
    if (
      selected.type !== 'kimi' ||
      (selected.base_url ?? base) !== base ||
      env.KIMI_CODE_BASE_URL ||
      env.KIMI_CODE_OAUTH_HOST ||
      env.KIMI_OAUTH_HOST
    ) {
      throw new Error('Kimi login scope mismatch.')
    }
    const key = selected.api_key ? literalKey(selected.api_key) : await kimiGrant(home, text)
    return { protocol: 'chat', base, key, model }
  }
  if (selected.oauth || !selected.api_key) {
    throw new Error('Unsupported Kimi credentials.')
  }
  const providerNames = {
    kimi: 'moonshot',
    openai: 'openai',
    openai_responses: 'openai',
    anthropic: 'anthropic',
    'google-genai': 'google'
  }
  const endpoint = knownModelEndpoint(providerNames[selected.type])
  return {
    protocol: selected.type === 'openai_responses' ? 'responses' : endpoint.protocol,
    base: reviewBase(endpoint.protocol, selected.base_url ?? endpoint.base),
    key: literalKey(selected.api_key),
    model
  }
}
