import type { HostCopyCode } from '#shared/host-copy/host-copy'
import { HostCopyError } from '#shared/host-copy/host-copy-error'
import type { AccountSignInResultProps } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'

export type SignInReason = NonNullable<AccountSignInResultProps['reason']>
const reasons = new WeakMap<Error, SignInReason>()

export function withSignInReason<T>(error: T, reason: SignInReason): T {
  if (error instanceof Error) {
    reasons.set(error, reason)
  }
  return error
}

const hostReasons: Partial<Record<HostCopyCode, SignInReason>> = {
  codexCustomProviderPinned: 'config_blocked',
  codexCliNotFound: 'cli_missing',
  codexCliCannotRun: 'cli_unrunnable',
  claudeCliNotFound: 'cli_missing',
  codexNoSignInLink: 'link_failed',
  claudeSignInFailed: 'link_failed',
  codexLoginWithoutEmail: 'identity_missing',
  claudeLoginWithoutEmail: 'identity_missing'
}

export function signInReason(error: unknown): SignInReason {
  if (!(error instanceof Error)) {
    return 'unknown'
  }
  const tagged = reasons.get(error)
  if (error instanceof HostCopyError) {
    return tagged ?? hostReasons[error.data.hostCopy.code] ?? 'unknown'
  }
  if (tagged) {
    return tagged
  }
  const syscall = 'syscall' in error && typeof error.syscall === 'string' ? error.syscall : ''
  if (syscall.startsWith('spawn')) {
    return 'cli_unrunnable'
  }
  return STORAGE.test(syscall) ? 'storage' : 'unknown'
}

const STORAGE = /^(open|mkdir|rename|copyfile|unlink|read|write|stat|lstat|rmdir|chmod)$/
const NETWORK =
  /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ENETUNREACH|EAI_AGAIN|ETIMEDOUT|auth error 502|bad gateway|connection refused|dns error|tls handshake|proxy authentication required)\b/i
const UNSUPPORTED =
  /(?:unknown option|unexpected argument|unrecognized subcommand) ['"]?(?:--claudeai|--device-auth|app-server|auth|login)\b/i

const failures: [RegExp, SignInReason][] = [
  [/Port 127\.0\.0\.1:\d+ is already in use|\bEADDRINUSE\b/i, 'callback_busy'],
  [NETWORK, 'network'],
  [/credentials could not be saved locally/i, 'storage'],
  [UNSUPPORTED, 'unsupported_cli']
]

export function loginFailureReason(
  text: string,
  fallback: SignInReason = 'process_exit'
): SignInReason {
  return failures.find(([pattern]) => pattern.test(text))?.[1] ?? fallback
}
