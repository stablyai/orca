import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import type { ClaudeManagedAccount } from '#shared/agent-accounts/managed-account-types'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'

const WINDOWS_READ_RETRY_DELAYS_MS = [25, 50] as const

type StateObjectReadResult =
  | { kind: 'parsed'; value: Record<string, unknown> | null }
  | { kind: 'absent' }
  | { kind: 'io-error' }

function isRetryableWindowsReadError(error: unknown, platform: NodeJS.Platform): boolean {
  return (
    platform === 'win32' &&
    error instanceof Error &&
    'code' in error &&
    (error.code === 'EBUSY' || error.code === 'EPERM' || error.code === 'EACCES')
  )
}

async function readFileWithWindowsLockRetry(
  stateFile: string,
  platform: NodeJS.Platform
): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await readFile(stateFile, 'utf8')
    } catch (error) {
      const waitMs = WINDOWS_READ_RETRY_DELAYS_MS[attempt]
      if (waitMs === undefined || !isRetryableWindowsReadError(error, platform)) {
        throw error
      }
      await delay(waitMs)
    }
  }
}

export async function readClaudeStateObjectAsync(
  stateFile: string,
  platform: NodeJS.Platform = process.platform
): Promise<StateObjectReadResult> {
  let raw: string
  try {
    raw = await readFileWithWindowsLockRetry(stateFile, platform)
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'absent' } : { kind: 'io-error' }
  }
  try {
    const state: unknown = parseJsonWithoutByteOrderMark(raw)
    if (state && typeof state === 'object' && !Array.isArray(state)) {
      return { kind: 'parsed', value: Object.fromEntries(Object.entries(state)) }
    }
  } catch {
    // Valid I/O read of malformed or empty bytes is deterministic for this stat signature.
  }
  return { kind: 'parsed', value: null }
}

type ClaudeLoginIdentity = Pick<
  ClaudeManagedAccount,
  'email' | 'organizationUuid' | 'claudeUser' | 'setupTokenAddedAt'
>

/** Claude's own IDs decide when both sides have them. Otherwise missing organization IDs permit an email-only match. A setup token's label never matches. */
export function isSameClaudeLogin(left: ClaudeLoginIdentity, right: ClaudeLoginIdentity): boolean {
  if (left.setupTokenAddedAt || right.setupTokenAddedAt) {
    return false
  }
  if (left.claudeUser && right.claudeUser) {
    return isDeepStrictEqual(left.claudeUser, right.claudeUser)
  }
  return (
    left.email.trim().toLowerCase() === right.email.trim().toLowerCase() &&
    (!left.organizationUuid ||
      !right.organizationUuid ||
      left.organizationUuid === right.organizationUuid)
  )
}
