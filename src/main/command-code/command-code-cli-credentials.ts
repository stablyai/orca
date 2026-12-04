import { homedir } from 'node:os'
import { join } from 'node:path'
import { hasCommandCodeApiKey, readCommandCodeApiKey } from './command-code-api-key-store'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import type { CommandCodeCliCredentialSource } from '../../shared/agent-accounts/usage-credentials/command-code-credentials'

const AUTH_FILE_MAX_BYTES = 1_000_000

export type CommandCodeCliCredentials = {
  apiKey: string
  source: CommandCodeCliCredentialSource
}

function acceptKey(
  value: unknown,
  source: CommandCodeCliCredentialSource
): CommandCodeCliCredentials | null {
  if (typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value)) {
    return null
  }
  return { apiKey: value.trim(), source }
}

/** Mirrors the CLI: COMMAND_CODE_API_KEY overrides the login saved by `cmd login`. */
export async function readCommandCodeCliCredentials(
  authPath: string = join(homedir(), '.commandcode', 'auth.json'),
  environment: NodeJS.ProcessEnv = process.env
): Promise<CommandCodeCliCredentials | null> {
  const override = environment.COMMAND_CODE_API_KEY
  if (override !== undefined && override !== '') {
    // A malformed override must not silently select the account saved by the CLI login.
    return acceptKey(override, 'environment')
  }
  try {
    const { buffer } = await readNodeFileWithinLimit(authPath, AUTH_FILE_MAX_BYTES, {
      regularFileOnly: true
    })
    const parsed: unknown = JSON.parse(buffer.toString('utf8'))
    return parsed && typeof parsed === 'object' && 'apiKey' in parsed
      ? acceptKey(parsed.apiKey, 'cli-login')
      : null
  } catch {
    return null
  }
}

/** An Orca-saved key wins; the CLI's credentials are only a fallback when none is saved. */
export async function resolveCommandCodeUsageApiKey(): Promise<string | null> {
  // An unreadable saved key must surface as an error rather than fall back to another account.
  return (await readCommandCodeApiKey()) ?? (await readCommandCodeCliCredentials())?.apiKey ?? null
}

/** Whether usage can be read at all, which gates the status-bar meter. */
export async function hasCommandCodeUsageCredential(): Promise<boolean> {
  return (await hasCommandCodeApiKey()) || (await readCommandCodeCliCredentials()) !== null
}
