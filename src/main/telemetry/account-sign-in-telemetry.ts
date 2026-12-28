// Closed-enum, non-throwing telemetry for finished saved-account sign-in attempts.
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE as CLAUDE_EARLY } from '../../shared/agent-accounts/claude/claude-sign-in-link'
import { CLAUDE_PASTED_CODE_REJECTED_MESSAGE as CLAUDE_CODE_REFUSED } from '../claude-accounts/sign-in/claude-pasted-code-login'
import * as codex from '../../shared/agent-accounts/codex/codex-auth-errors'
import type { AccountSignInResultProps as Props } from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { SIGN_IN_REPLACED } from '../runtime/caller-owned-sign-in-flows'
import { track } from './client'

type Result = Props['result']
export type SignInOutcome = Exclude<Result, 'ok'>
type Target = { accountId?: string; runtime?: string }
type Stoppable = { signal: AbortSignal; stopped?: () => string | null }
type AccountRow = { id: string; managedAuthRuntime?: string; managedHomeRuntime?: string }
const EARLY = [CLAUDE_EARLY, codex.CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE]
const CANCEL = ['Claude sign-in was cancelled.', codex.CODEX_LOGIN_CANCELLED_MESSAGE]
const OAUTH_DENIED_RE =
  /\baccess_denied\b|authorization (?:request )?(?:was )?denied|sign-?in (?:was )?denied|login (?:was )?denied/i

export const hasOAuthDenialText = (text: string): boolean => OAUTH_DENIED_RE.test(text)
export const signInError = (msg: string, signInOutcome: SignInOutcome, options?: ErrorOptions) =>
  Object.assign(new Error(msg, options), { signInOutcome })

export function classifySignInError(err: unknown, replaced = false, stopped?: string | null) {
  const code = err && typeof err === 'object' && 'signInOutcome' in err ? err.signInOutcome : null
  const [msg, name] = err instanceof Error ? [err.message, err.name] : ['', '']
  const timedOut =
    stopped === 'silent' || stopped === 'noPrompt' || name === 'CodexAppServerTimeoutError'
  const refused = name === 'AgyForeignCredentialAuthority' || msg === CLAUDE_CODE_REFUSED
  if (code === 'timeout' || timedOut) {
    return 'timeout'
  }
  if (code === 'closed_early' || EARLY.includes(msg)) {
    return 'closed_early'
  }
  if (code === 'cancelled' || stopped === 'cancelled' || CANCEL.includes(msg)) {
    return replaced ? 'replaced' : 'cancelled'
  }
  return code === 'refused' || refused ? 'refused' : 'error'
}

export function createSignInAttempt(
  provider: Props['provider'],
  kind: Props['kind'],
  way: Props['way'],
  runtime: Props['runtime']
) {
  let done = false
  let activeWay = way
  return {
    setWay: (next: Props['way']) => void (activeWay = next),
    finish: (result?: Result): void => {
      if (!done && result) {
        done = true
        try {
          track('account_sign_in_result', { provider, kind, way: activeWay, result, runtime })
        } catch {}
      }
    }
  }
}

type SignInAttempt = {
  cancelled: boolean
  replaced: boolean
  /** Stops its login; unset until that starts, null once it has ended. */
  stop?: (() => boolean) | null
}

export function createSignInTracker(
  provider: 'claude' | 'codex',
  accounts: () => readonly AccountRow[]
) {
  // Unsettled sign-ins in the order asked for. The account queue runs one at a time, so the first is
  // the one running and the last is the one Cancel means.
  const attempts: SignInAttempt[] = []
  const label = provider === 'claude' ? 'Claude' : 'Codex'
  const cancel = (): boolean => {
    const attempt = attempts.at(-1)
    if (!attempt || attempt.stop !== undefined) {
      return attempt?.stop?.() ?? false
    }
    const accepted = !attempt.cancelled
    attempt.cancelled = true
    return accepted
  }
  return {
    setCancel: (stop: (() => boolean) | null): void => {
      const attempt = attempts[0]
      if (attempt) {
        attempt.stop = stop
        if (attempt.cancelled) {
          stop?.()
        }
      }
    },
    cancel,
    /** `replaced`: a new sign-in asks, and must enter the account queue in the same tick. */
    supersede: (replaced = false): void => {
      const attempt = attempts.at(-1)
      if (attempt && cancel()) {
        attempt.replaced = replaced
        console.info(
          `[${provider}-accounts] Cancelled a pending ${label} login superseded by a new request.`
        )
      }
      if (replaced) {
        attempts.push({ cancelled: false, replaced: false })
      }
    },
    watch: async <T>(way: Props['way'], t: Target, p: Promise<T>, ch?: Stoppable): Promise<T> => {
      const running = attempts[0]
      const row = t.accountId ? accounts().find((a) => a.id === t.accountId) : undefined
      const raw = row?.managedAuthRuntime ?? row?.managedHomeRuntime ?? t.runtime
      const kind = t.accountId ? 'sign_in_again' : 'add'
      const attempt = createSignInAttempt(provider, kind, way, raw === 'wsl' ? 'wsl' : 'local')
      try {
        const res = await p
        attempt.finish('ok')
        return res
      } catch (err) {
        const wasReplaced = running?.replaced || ch?.signal.reason === SIGN_IN_REPLACED
        attempt.finish(classifySignInError(err, wasReplaced, ch?.stopped?.()))
        throw err
      } finally {
        attempts.shift()
      }
    }
  }
}
