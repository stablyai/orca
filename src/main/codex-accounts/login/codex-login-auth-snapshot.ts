import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import { isCodexSubscriptionAuth } from '../credentials/codex-account-identity'
import { readCodexAuthIdentity } from '../credentials/codex-auth-identity'

/** The bytes of a managed home's auth.json, null when absent, undefined when unreadable. */
export function readLoginAuthSnapshot(authJsonPath: string): string | null | undefined {
  try {
    return readFileSync(authJsonPath, 'utf-8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    // Unreadable snapshots cannot prove that a later credential belongs to this login.
    return undefined
  }
}

export function loginAuthChanged(
  initial: string | null | undefined,
  current: string | null | undefined
): boolean {
  // Compare credential bytes so metadata-only touches cannot prematurely end reauthentication.
  return initial !== undefined && current !== undefined && current !== null && current !== initial
}

// The browser may close after credentials are saved but before Codex finishes its callback.
export function watchWindowsLoginAuth(authenticated: () => boolean, finish: () => void) {
  let grace: ReturnType<typeof setTimeout> | undefined
  const poll = setInterval(() => {
    if (authenticated()) {
      clearInterval(poll)
      grace = setTimeout(finish, 5_000)
    }
  }, 500)
  return () => {
    clearInterval(poll)
    clearTimeout(grace)
  }
}

type CodexLoginCredentialCheck =
  | { kind: 'valid' }
  | { kind: 'absent'; error: unknown }
  | { kind: 'unreadable'; error: unknown }
  | { kind: 'unchanged' }
  | { kind: 'invalid' }

async function checkCodexLoginCredentials(
  authJsonPath: string,
  initialSnapshot: string | null | undefined,
  hasBaseline: boolean
): Promise<CodexLoginCredentialCheck> {
  let contents: string
  try {
    contents = await readFile(authJsonPath, 'utf-8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'absent', error } : { kind: 'unreadable', error }
  }
  if (hasBaseline && initialSnapshot !== undefined && contents === initialSnapshot) {
    return { kind: 'unchanged' }
  }
  try {
    const parsed: unknown = JSON.parse(contents)
    if (isCodexSubscriptionAuth(parsed) && readCodexAuthIdentity(contents)?.email) {
      return { kind: 'valid' }
    }
  } catch {
    // Malformed or partial JSON fails validation below.
  }
  return { kind: 'invalid' }
}

/** Returns null when the login succeeded, or the error to reject with. */
export async function resolveCodexLoginCloseError(args: {
  authJsonPath: string
  initialSnapshot: string | null | undefined
  hasBaseline: boolean
  postAuthKillStarted: boolean
  code: number | null
  exitCodeUnknown: boolean
  output: string
}): Promise<Error | null> {
  const { authJsonPath, initialSnapshot, hasBaseline, postAuthKillStarted, code, exitCodeUnknown } =
    args
  // A forced post-auth exit remains successful unless credentials are definitively absent.
  // An unreadable snapshot cannot revoke success and trigger destructive rollback.
  if (postAuthKillStarted) {
    const authCheck = await checkCodexLoginCredentials(authJsonPath, initialSnapshot, hasBaseline)
    if (authCheck.kind !== 'absent') {
      return null
    }
  }
  if (code === 0) {
    const authCheck = await checkCodexLoginCredentials(authJsonPath, initialSnapshot, hasBaseline)
    if (authCheck.kind === 'valid' || authCheck.kind === 'unreadable') {
      return null
    }
    // `start /wait` exits 0 even when the login console is closed early; only written credentials prove success.
    if (exitCodeUnknown || authCheck.kind === 'absent') {
      console.warn(
        '[codex-accounts] Codex sign-in ended without valid credentials:',
        authCheck.kind === 'absent' ? authCheck.error : authCheck.kind
      )
      return new HostCopyError('codexSignInClosedEarly')
    }
    // The CLI genuinely exited 0 and wrote auth.json, so let registration report the specific identity error.
    return null
  }
  const trimmedOutput = args.output.trim()
  if (trimmedOutput) {
    return new Error(`Codex login failed: ${trimmedOutput}`)
  }
  return code === null
    ? new HostCopyError('codexLoginExitedWithoutCode')
    : new HostCopyError('codexLoginExited', { code: String(code) })
}
