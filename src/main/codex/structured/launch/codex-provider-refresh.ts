import { createHash } from 'node:crypto'
import { parse as parseToml } from 'smol-toml'
import { isPlainRecord } from '../../../../shared/validation/plain-record'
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
  fileKey: 'present' | 'missing' | 'unused'
  fingerprint: string
}

export async function readCodexProviderSnapshot(
  codexHome: string | null | undefined,
  provider: unknown
): Promise<CodexProviderSnapshot | undefined> {
  if (typeof provider !== 'string' || !provider || provider === 'openai') {
    return undefined
  }
  const home = codexHome || getSystemCodexHomePath()
  try {
    const config = parseToml(await readCodexHomeFile(home, 'config.toml'))
    // Resume is pinned to the saved provider. Never apply another provider's credentials to it.
    if (config.model_provider !== provider || !isPlainRecord(config.model_providers)) {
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
      entry.requires_openai_auth === true && !entry.experimental_bearer_token
        ? await readCodexHomeFile(home, 'auth.json')
        : undefined
    const key = auth ? codexApiKeyDigest(auth) : null
    return {
      provider,
      fileKey: key ? 'present' : auth !== undefined && !auth.trim() ? 'missing' : 'unused',
      fingerprint: digest(
        JSON.stringify([
          entry.base_url,
          entry.wire_api,
          entry.requires_openai_auth,
          entry.env_key,
          entry.experimental_bearer_token,
          entry.http_headers,
          entry.env_http_headers,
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
  previous: CodexProviderSnapshot
): Promise<boolean> {
  const current = await readCodexProviderSnapshot(home, previous.provider)
  // A switcher may temporarily remove auth.json while replacing it.
  if (!current || (previous.fileKey === 'present' && current.fileKey === 'missing')) {
    return false
  }
  return current.fingerprint !== previous.fingerprint
}
