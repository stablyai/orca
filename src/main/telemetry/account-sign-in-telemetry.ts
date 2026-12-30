// Closed-enum, non-throwing telemetry for finished saved-account sign-in attempts.
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE as CLAUDE_EARLY } from '../../shared/agent-accounts/claude/claude-sign-in-link'
import { CLAUDE_PASTED_CODE_REJECTED_MESSAGE as CLAUDE_CODE_REFUSED } from '../claude-accounts/sign-in/claude-pasted-code-login'
import * as codex from '../../shared/agent-accounts/codex/codex-auth-errors'
import type { AccountSignInResultProps as Props } from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { SIGN_IN_REPLACED } from '../runtime/caller-owned-sign-in-flows'
import { signInReason, type SignInReason } from './sign-in-failure'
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
    finish: (
      result?: Result,
      reason: SignInReason = 'unknown',
      planSingleAnswered?: boolean
    ): void => {
      if (!done && result) {
        done = true
        try {
          track('account_sign_in_result', {
            provider,
            kind,
            way: activeWay,
            result,
            runtime,
            ...(result === 'error' || (provider === 'antigravity' && result === 'refused')
              ? { reason }
              : {}),
            ...(planSingleAnswered ? { plan_single_answered: true } : {})
          })
        } catch {}
      }
    }
  }
}

export function createSignInTracker(
  provider: 'claude' | 'codex',
  accounts: () => readonly AccountRow[]
) {
  let cancelFn: (() => boolean) | null = null
  let active: (() => void) | null = null
  const cancel = (): boolean => cancelFn?.() ?? false
  const label = provider === 'claude' ? 'Claude' : 'Codex'
  const supersede = (replaced = false): void => {
    if (cancel()) {
      void (replaced && active?.())
      console.info(
        `[${provider}-accounts] Cancelled a pending ${label} login superseded by a new request.`
      )
    }
  }
  return {
    setCancel: (fn: (() => boolean) | null) => void (cancelFn = fn),
    cancel,
    supersede,
    /** Once `check` passes, supersedes the login pending now; one started in between is not the caller's. */
    supersedeAfter: async <T>(check: Promise<T>): Promise<T> => {
      const held = cancelFn
      const value = await check
      void (held && held === cancelFn && supersede())
      return value
    },
    watch: async <T>(way: Props['way'], t: Target, p: Promise<T>, ch?: Stoppable): Promise<T> => {
      let replaced = false
      const row = t.accountId ? accounts().find((a) => a.id === t.accountId) : undefined
      const raw = row?.managedAuthRuntime ?? row?.managedHomeRuntime ?? t.runtime
      const kind = t.accountId ? 'sign_in_again' : 'add'
      const attempt = createSignInAttempt(provider, kind, way, raw === 'wsl' ? 'wsl' : 'local')
      const mark = () => void (replaced = true)
      active = mark
      try {
        const res = await p
        attempt.finish('ok')
        return res
      } catch (err) {
        const wasReplaced = replaced || ch?.signal.reason === SIGN_IN_REPLACED
        attempt.finish(classifySignInError(err, wasReplaced, ch?.stopped?.()), signInReason(err))
        throw err
      } finally {
        active = active === mark ? null : active
      }
    }
  }
}
