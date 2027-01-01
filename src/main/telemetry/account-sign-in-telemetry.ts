// Closed-enum, non-throwing telemetry for finished saved-account sign-in attempts.
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE as CLAUDE_EARLY } from '#shared/agent-accounts/claude/claude-sign-in-link'
import { CLAUDE_PASTED_CODE_REJECTED_MESSAGE as CLAUDE_CODE_REFUSED } from '../claude-accounts/sign-in/claude-pasted-code-login'
import * as codex from '#shared/agent-accounts/codex/codex-auth-errors'
import type { AccountSignInResultProps as Props } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { SIGN_IN_REPLACED } from '../runtime/caller-owned-sign-in-flows'
import { signInReason, type SignInReason } from './sign-in-failure'
import { track } from './client'
import { HostCopyError } from '#shared/host-copy/host-copy-error'

type Result = Props['result']
export type SignInOutcome = Exclude<Result, 'ok'>
type Target = { accountId?: string; runtime?: string; getsMissingProgram?: boolean }
type Stoppable = { signal: AbortSignal; stopped?: () => string | null }
type AccountRow = { id: string; managedAuthRuntime?: string; managedHomeRuntime?: string }
const EARLY = [CLAUDE_EARLY, codex.CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE]
const CANCEL = ['Claude sign-in was cancelled.', codex.CODEX_LOGIN_CANCELLED_MESSAGE]
const OAUTH_DENIED_RE =
  /\baccess_denied\b|authorization (?:request )?(?:was )?denied|sign-?in (?:was )?denied|login (?:was )?denied/i

/** The misses a window answers by getting the program; any other, such as a copy only Windows has, ends the Add. */
const PROGRAM_NOT_FOUND = new Set(['claudeCliNotFound', 'codexCliNotFound'])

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
  const live = new Set<(replaced: boolean) => boolean>()
  function cancel(replaced = false): boolean {
    let accepted = false
    for (const stop of live) {
      accepted = stop(replaced) || accepted
    }
    return accepted
  }
  function supersede(replaced = false): void {
    if (cancel(replaced)) {
      const label = provider === 'claude' ? 'Claude' : 'Codex'
      console.info(
        `[${provider}-accounts] Cancelled a pending ${label} login superseded by a new request.`
      )
    }
  }
  function begin() {
    supersede(true)
    let cancelled = false
    let replaced = false
    let stop: (() => boolean) | null | undefined
    function cancelAttempt(byReplacement = false): boolean {
      if (cancelled || stop === null || stop?.() === false) {
        return false
      }
      cancelled = true
      replaced = byReplacement
      return true
    }
    live.add(cancelAttempt)
    function check() {
      if (cancelled) {
        throw new Error(CANCEL[provider === 'claude' ? 0 : 1])
      }
    }
    function setCancel(fn: (() => boolean) | null) {
      stop = fn
    }
    async function watch<T>(
      way: Props['way'],
      t: Target,
      run: () => Promise<T>,
      ch?: Stoppable
    ): Promise<T> {
      const row = t.accountId ? accounts().find((a) => a.id === t.accountId) : undefined
      const raw = row?.managedAuthRuntime ?? row?.managedHomeRuntime ?? t.runtime
      const kind = t.accountId ? 'sign_in_again' : 'add'
      const attempt = createSignInAttempt(provider, kind, way, raw === 'wsl' ? 'wsl' : 'local')
      try {
        check()
        const res = await run()
        attempt.finish('ok')
        return res
      } catch (err) {
        // The window goes on to get the program, signs in again and counts an Add that ends before that.
        const missed = err instanceof HostCopyError && PROGRAM_NOT_FOUND.has(err.data.hostCopy.code)
        if (t.getsMissingProgram && raw !== 'wsl' && missed) {
          throw err
        }
        const wasReplaced = replaced || ch?.signal.reason === SIGN_IN_REPLACED
        attempt.finish(classifySignInError(err, wasReplaced, ch?.stopped?.()), signInReason(err))
        throw err
      }
    }
    const end = () => void live.delete(cancelAttempt)
    return { check, setCancel, watch, end, cancel: () => cancelAttempt() }
  }
  return { begin, cancel, supersede }
}

export type PendingSignIn = ReturnType<ReturnType<typeof createSignInTracker>['begin']>
