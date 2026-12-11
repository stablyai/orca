import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Read a file's contents, or undefined when it does not exist. Other read errors throw. */
export function readOptionalFile(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

/** The value of `KEY=` in dotenv-style content, or undefined when absent/empty. */
export function parseEnvValue(envContent: string, key: string): string | undefined {
  for (const line of envContent.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line)
    if (match && match[1] === key && match[2].trim()) {
      return match[2].trim().replace(/^["']|["']$/g, '')
    }
  }
  return undefined
}

/** Set or replace `KEY` in dotenv-style content; removes it when value is undefined. */
export function upsertEnvValue(envContent: string, key: string, value: string | undefined): string {
  const lines = envContent.split(/\r?\n/).filter((line) => {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/.exec(line)
    return !match || match[1] !== key
  })
  if (value !== undefined) {
    lines.push(`${key}=${value}`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * Launch env for one managed Vibe account: VIBE_HOME plus the account's own key pinned
 * explicitly. Vibe preserves nonempty MISTRAL_API_KEY values, so an inherited key would
 * otherwise override the account's .env; empty means "use the managed home's store".
 */
export function mistralVibeAccountEnvironment(directory: string): Record<string, string> {
  const dataHome = join(directory, 'data')
  const key = parseEnvValue(readOptionalFile(join(dataHome, '.env')) ?? '', 'MISTRAL_API_KEY') ?? ''
  return { VIBE_HOME: dataHome, MISTRAL_API_KEY: key }
}

/**
 * Vibe's OS-keyring slot (`ai.mistral.vibe` / `MISTRAL_API_KEY`) is shared by every
 * VIBE_HOME, so read it only to persist an account-specific copy, never at launch.
 */
export function readKeyringVibeApiKey(): string | undefined {
  try {
    if (process.platform === 'darwin') {
      for (const service of ['ai.mistral.vibe', 'MISTRAL_API_KEY']) {
        try {
          const out = execFileSync('security', ['find-generic-password', '-s', service, '-w'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore']
          }).trim()
          if (out) {
            return out
          }
        } catch {
          // Try the next slot name.
        }
      }
    } else if (process.platform === 'linux') {
      const out = execFileSync('secret-tool', ['lookup', 'service', 'ai.mistral.vibe'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
      return out || undefined
    }
  } catch {
    // No keyring available; the caller falls back to other sources.
  }
  return undefined
}
