// Closed-enum, non-throwing telemetry for finished saved-account sign-in attempts.
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE as CLAUDE_EARLY } from '../../shared/agent-accounts/claude/claude-sign-in-link'
import * as codex from '../../shared/agent-accounts/codex/codex-auth-errors'
import * as agy from '../../shared/agent-accounts/antigravity/antigravity-sign-in-sentences'
import { errorMessage } from '../../shared/errors/error-message'
import type { AccountSignInResultProps as Props } from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { track } from './client'

type Result = Props['result']
type Target = { accountId?: string; runtime?: string }
type Stoppable = { readonly signal: AbortSignal; readonly stopped?: () => string | null }
type AccountRow = { id: string; managedAuthRuntime?: string; managedHomeRuntime?: string }
const EARLY = [CLAUDE_EARLY, codex.CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE]
const CANCEL = ['Claude sign-in was cancelled.', codex.CODEX_LOGIN_CANCELLED_MESSAGE]
const REFUSED = [agy.ANTIGRAVITY_SUBSCRIPTION_REQUIRED, agy.ANTIGRAVITY_ACCOUNT_INELIGIBLE]
const TIMEOUT_RE = /took too long|timed out|exceeded \d+ms/i
const REFUSED_RE =
  /^(?:Claude sign-in was denied\b|Claude did not accept that code\b|This Claude account is already added\.$|You signed in as |Choose a WSL distro before signing in\.$|Orca cannot add a Codex OAuth account\b|Sign in with the original Antigravity account\.$|This agy (?:command cannot isolate sign-in|launch uses a different credential authority)|Update agy to sign in again\.$|Google didn't accept that code\b|Google sign-in for Antigravity was not approved\b|Antigravity needs a billing plan chosen\b|Antigravity is signed in with a unified Google session\b)|\baccess_denied\b|authorization (?:request )?(?:was )?denied|sign-?in (?:was )?denied|login (?:was )?denied/i

function emit(props: Props): void {
  try {
    track('account_sign_in_result', props)
  } catch {}
}

export function classifySignInError(err: unknown, replaced = false, stopped?: string | null) {
  const obj = err && typeof err === 'object' ? err : null
  const msg = obj && 'error' in obj && typeof obj.error === 'string' ? obj.error : errorMessage(err)
  const cancelled = CANCEL.includes(msg)
  const appTimeout = err instanceof Error && err.name === 'CodexAppServerTimeoutError'
  const rules: [boolean, Exclude<Result, 'ok'>][] = [
    [stopped === 'silent' || stopped === 'noPrompt', 'timeout'],
    [Boolean(obj && 'verificationRequired' in obj && obj.verificationRequired === true), 'refused'],
    [EARLY.includes(msg), 'closed_early'],
    [replaced && cancelled, 'replaced'],
    [stopped === 'cancelled' || cancelled, 'cancelled'],
    [TIMEOUT_RE.test(msg) || appTimeout, 'timeout'],
    [REFUSED.includes(msg) || REFUSED_RE.test(msg), 'refused']
  ]
  return rules.find(([hit]) => hit)?.[1] ?? 'error'
}

export function createAntigravitySignInAttempt(signInAgain: boolean) {
  let done = false
  let way: Props['way'] = 'pasted_code'
  const kind: Props['kind'] = signInAgain ? 'sign_in_again' : 'add'
  const finish = (result: Result): void => {
    if (!done) {
      done = true
      emit({ provider: 'antigravity', kind, way, result, runtime: 'local' })
    }
  }
  const phases: Record<string, Result | undefined> = {
    signedIn: 'ok',
    cancelled: 'cancelled',
    expired: 'timeout'
  }
  return {
    setWay: (next: Props['way']) => void (way = next),
    finishPhase: (phase: string, detail?: unknown) =>
      finish(phases[phase] ?? (detail === undefined ? 'error' : classifySignInError(detail)))
  }
}

export function createSignInTracker(
  provider: 'claude' | 'codex',
  accounts: () => readonly AccountRow[]
) {
  let cancelFn: (() => boolean) | null = null
  let active: (() => void) | null = null
  const cancel = (): boolean => cancelFn?.() ?? false
  const tag = `[${provider}-accounts]`
  const name = provider === 'claude' ? 'Claude' : 'Codex'
  return {
    setCancel: (fn: (() => boolean) | null) => void (cancelFn = fn),
    cancel,
    supersede: (replaced = false): void => {
      if (cancel()) {
        void (replaced && active?.())
        console.info(`${tag} Cancelled a pending ${name} login superseded by a new request.`)
      }
    },
    watch: async <T>(way: Props['way'], t: Target, p: Promise<T>, ch?: Stoppable): Promise<T> => {
      let replaced = false
      const row = t.accountId ? accounts().find((a) => a.id === t.accountId) : undefined
      const rt = row?.managedAuthRuntime ?? row?.managedHomeRuntime ?? t.runtime
      const runtime: Props['runtime'] = rt === 'wsl' ? 'wsl' : 'local'
      const kind: Props['kind'] = t.accountId ? 'sign_in_again' : 'add'
      const mark = () => void (replaced = true)
      active = mark
      let result: Result = 'ok'
      try {
        return await p
      } catch (err) {
        result = classifySignInError(err, replaced, ch?.stopped?.())
        throw err
      } finally {
        active = active === mark ? null : active
        emit({ provider, kind, way, result, runtime })
      }
    }
  }
}
