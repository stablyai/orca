// Closed-enum, non-throwing telemetry for finished saved-account sign-in attempts.
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE as CLAUDE_EARLY } from '../../shared/agent-accounts/claude/claude-sign-in-link'
import * as codex from '../../shared/agent-accounts/codex/codex-auth-errors'
import type { AccountSignInResultProps as Props } from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { track } from './client'

type Result = Props['result']
export type SignInOutcome = Exclude<Result, 'ok'>
type Target = { accountId?: string; runtime?: string }
type Stoppable = { signal: AbortSignal; stopped?: () => string | null; replaced?: () => boolean }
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
  const rules: [boolean, SignInOutcome][] = [
    [code === 'timeout' || timedOut, 'timeout'],
    [code === 'closed_early' || EARLY.includes(msg), 'closed_early'],
    [
      code === 'cancelled' || stopped === 'cancelled' || CANCEL.includes(msg),
      replaced ? 'replaced' : 'cancelled'
    ],
    [code === 'refused' || name === 'AgyForeignCredentialAuthority', 'refused']
  ]
  return rules.find(([hit]) => hit)?.[1] ?? 'error'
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
    finish: (result: Result): void => {
      if (!done) {
        done = true
        try {
          track('account_sign_in_result', { provider, kind, way: activeWay, result, runtime })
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
        const wasReplaced = replaced || ch?.replaced?.() === true
        attempt.finish(classifySignInError(err, wasReplaced, ch?.stopped?.()))
        throw err
      } finally {
        active = active === mark ? null : active
      }
    }
  }
}
