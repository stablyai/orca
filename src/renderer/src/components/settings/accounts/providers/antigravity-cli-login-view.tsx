import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
import {
  antigravityCliLogin,
  antigravityCliLoginUsage,
  savedAgyMinimum
} from '#shared/agent-accounts/antigravity/antigravity-cli-login'
import type { AntigravityAccountState } from '#shared/agent-accounts/antigravity/antigravity-account-types'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { Translate } from '@/i18n/use-translate'
import { AgentCliUpdateButton } from '@/components/agent-cli-update/AgentCliUpdateButton'
import { antigravityUnreadReason } from '@/components/status-bar/accounts/AntigravityUnreadUsage'
import { SignInAgainButton, type AccountProblem } from '../account-problem'
import { cliLoginHintText } from '../cli-login-hint'
import { AntigravityCliLoginSignIn, type AntigravityCliLoginView } from './AntigravityCliLoginRow'
import { agyExpiredOn, type agyAccountView } from './antigravity-account-view'

type State = AntigravityAccountState | null
type View = ReturnType<typeof agyAccountView>

/** Whether agy is too old for this host's saved accounts, which each keep a login of their own. */
export function agyTooOldForSavedAccounts(
  state: State,
  installed: string | null | undefined,
  platform: string | null | undefined
): boolean {
  return Boolean(
    state?.signedOutAccountIds &&
    installed &&
    !hasReachedAppVersion(installed, savedAgyMinimum(platform))
  )
}

/** Null where the computer's login isn't a choice of its own, or while a search leaves it out. */
function antigravityCliLoginView({
  state,
  view,
  live,
  lastRead,
  here,
  host,
  tooOld,
  signIn,
  matches,
  locale,
  t
}: {
  state: State
  view: View
  live: ProviderRateLimits | null | undefined
  lastRead: ProviderRateLimits | null | undefined
  here: boolean
  host: string
  tooOld: boolean
  signIn: AntigravityCliLoginView['signIn']
  matches: (...values: (string | null | undefined)[]) => boolean
  locale: string
  t: Translate
}): AntigravityCliLoginView | null {
  const cli = antigravityCliLogin(state)
  if (!cli || !matches(cliLoginLabel('antigravity', t), cli.login?.email)) {
    return null
  }
  const { login, active, savedId } = cli
  const stopped = login?.cannotRefresh || (active && state?.chatAgySignedOut)
  const saved = savedId === undefined ? null : savedId !== null
  return {
    ...cli,
    hint: cliLoginHintText(saved, login === null, here, host, t),
    expiredOn:
      stopped && login?.expiredAt !== undefined ? agyExpiredOn(login.expiredAt, locale, t) : null,
    usage: antigravityCliLoginUsage(cli, live, lastRead, (id) => view.readings.get(id)),
    signIn,
    canAdd: !tooOld && !state?.agyAdcAuth
  }
}

/** What the closed provider says about the login in use, and its button when that login needs one. */
function antigravityClosedRow({
  state,
  view,
  cli,
  updateAgy,
  current,
  name,
  problem,
  signInAgain,
  t
}: {
  state: State
  view: View
  cli: AntigravityCliLoginView | null
  updateAgy: React.ReactNode
  current: string | undefined
  name: string
  /** Why the login in use must be renewed, on a host that shares it with agy. */
  problem: string | null
  /** Absent where Orca can't run the sign-in. */
  signInAgain?: { disabled: boolean; start: (accountId?: string) => void }
  t: Translate
}): {
  current: string | undefined
  hint?: string
  limits?: ProviderRateLimits | null
  button: React.ReactNode
  short: boolean
} {
  if (state?.agyAdcAuth) {
    return { current, button: null, short: false }
  }
  if (cli?.active) {
    const button =
      cli.login === null || cli.expiredOn ? <AntigravityCliLoginSignIn cli={cli} /> : null
    return {
      current: cliLoginLabel('antigravity', t),
      hint: cli.hint,
      limits: button ? null : cli.usage,
      button,
      short: cli.login === null
    }
  }
  const id = view.launchAccount?.id
  if (id && updateAgy) {
    return { current, button: updateAgy, short: true }
  }
  const signedOut = id !== undefined && state?.signedOutAccountIds?.includes(id)
  const reason = signedOut ? antigravityUnreadReason('sign-in-hold', t) : problem
  if (!reason) {
    return { current, limits: id ? view.readings.get(id) : undefined, button: null, short: false }
  }
  const lines: AccountProblem = { lines: [reason] }
  return {
    current,
    button: signInAgain ? (
      <SignInAgainButton
        identity={[name, current].filter(Boolean).join(' · ')}
        problem={lines}
        disabled={signInAgain.disabled}
        onSignIn={() => signInAgain.start(signedOut ? id : undefined)}
      />
    ) : (
      <span className="text-xs text-muted-foreground">{reason}</span>
    ),
    short: false
  }
}

type LoginArgs = Omit<Parameters<typeof antigravityCliLoginView>[0], 'here'>
type ClosedArgs = Omit<
  Parameters<typeof antigravityClosedRow>[0],
  'cli' | 'updateAgy' | 'problem' | 'state' | 'view' | 't'
>

/** The computer's own login, the update saved accounts may need, and what the closed provider shows. */
export function antigravityLoginRows({
  environmentId,
  expired,
  current,
  name,
  signInAgain,
  ...login
}: LoginArgs & ClosedArgs & { environmentId: string | null; expired: boolean }) {
  const { state, view, tooOld, locale, t } = login
  const cli = antigravityCliLoginView({ ...login, here: environmentId === null })
  const updateAgy = tooOld ? (
    <AgentCliUpdateButton
      detectionTarget={environmentId ? { kind: 'runtime', environmentId } : { kind: 'local' }}
      agent="antigravity"
      label={t('accounts.antigravity.updateAgy', 'Update agy')}
      size="toolbar"
    />
  ) : null
  const problem = expired ? agyExpiredOn(view.currentExpiredAt, locale, t) : null
  const closed = antigravityClosedRow({
    state,
    view,
    cli,
    updateAgy,
    current,
    name,
    problem,
    signInAgain,
    t
  })
  return { cli, updateAgy, closed }
}
