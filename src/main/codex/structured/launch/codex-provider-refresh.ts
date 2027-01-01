import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { parse as parseToml } from 'smol-toml'
import { isPlainRecord } from '#shared/validation/plain-record'
import { hasChatGptCredential } from '../../../codex-accounts/credentials/codex-credential-fields'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { readCodexHomeFile } from './codex-configured-launch-defaults'

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

// The server caches file API keys across threads. Ignore routine subscription token refreshes.
export function codexApiKeyDigest(contents: string): string | null {
  const key: unknown = contents ? JSON.parse(contents)?.OPENAI_API_KEY : null
  return typeof key === 'string' && key.trim() ? digest(key) : null
}

export type CodexProviderSnapshot = {
  provider: string
  fingerprint: string
}

// A missing baseline is recoverable. The thread's provider, never the current default, pins it.
export type CodexProviderTracking = { provider: string; fingerprint?: string }

export function trackCodexProvider(
  provider: unknown,
  baseline: CodexProviderSnapshot | undefined
): CodexProviderTracking | undefined {
  if (typeof provider !== 'string' || !provider || provider === 'openai') {
    return undefined
  }
  return baseline?.provider === provider ? baseline : { provider }
}

function orderedHeaders(value: unknown): unknown {
  return isPlainRecord(value)
    ? Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    : value
}

export async function readCodexProviderSnapshot(
  codexHome: string | null | undefined,
  expectedProvider?: string
): Promise<CodexProviderSnapshot | undefined> {
  const home = codexHome || getSystemCodexHomePath()
  try {
    const config = parseToml(await readCodexHomeFile(home, 'config.toml'))
    // Resume is pinned to the saved provider. Never apply another provider's credentials to it.
    const provider = config.model_provider
    if (
      typeof provider !== 'string' ||
      !provider ||
      provider === 'openai' ||
      (expectedProvider !== undefined && provider !== expectedProvider) ||
      !isPlainRecord(config.model_providers)
    ) {
      return undefined
    }
    const entry = config.model_providers[provider]
    if (!isPlainRecord(entry) || typeof entry.base_url !== 'string' || !entry.base_url.trim()) {
      return undefined
    }
    if (!URL.canParse(entry.base_url) || !/^https?:\/\//i.test(entry.base_url)) {
      return undefined
    }
    const auth =
      entry.requires_openai_auth === true && !entry.experimental_bearer_token && !entry.env_key
        ? await readCodexHomeFile(home, 'auth.json')
        : undefined
    const key = auth ? codexApiKeyDigest(auth) : null
    // A valid JSON object can still be a half-written login. Do not treat it as a new key.
    if (auth !== undefined && !key && (!auth || !hasChatGptCredential(JSON.parse(auth)?.tokens))) {
      return undefined
    }
    return {
      provider,
      fingerprint: digest(
        JSON.stringify([
          entry.base_url,
          entry.wire_api,
          entry.requires_openai_auth,
          entry.env_key,
          entry.experimental_bearer_token,
          orderedHeaders(entry.http_headers),
          orderedHeaders(entry.env_http_headers),
          key
        ])
      )
    }
  } catch {
    // A partial write is not a reason to drop a working thread.
    return undefined
  }
}

export async function codexProviderChanged(
  home: string | null | undefined,
  previous: CodexProviderTracking,
  owes: () => Promise<boolean>
): Promise<boolean | 'pending'> {
  const current = await readCodexProviderSnapshot(home, previous.provider)
  if (!current || current.fingerprint === previous.fingerprint || (await owes())) {
    return false
  }
  // Switchers replace config and auth separately. Only settle a changed candidate, then
  // let the existing bounded pre-send hold retry if the pair is still moving.
  await delay(200)
  const confirmed = await readCodexProviderSnapshot(home, previous.provider)
  if (!confirmed || confirmed.fingerprint === previous.fingerprint) {
    return false
  }
  return confirmed.fingerprint === current.fingerprint ? true : 'pending'
}
