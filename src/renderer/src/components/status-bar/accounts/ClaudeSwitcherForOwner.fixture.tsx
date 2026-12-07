import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ClaudeManagedAccountSummary,
  ClaudeRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ClaudeSwitcherForOwner } from './ClaudeSwitcherForOwner'
import { useAppStore } from '../../../store/index'

const claude: ProviderRateLimits = {
  provider: 'claude',
  status: 'error',
  error: 'The selected Claude account needs to sign in again.',
  usageMetadata: { failureKind: 'missing-credentials', attemptedSources: [] },
  session: null,
  weekly: null,
  updatedAt: Date.now()
}
const usage: ProviderRateLimits = {
  ...claude,
  status: 'ok',
  error: null,
  weekly: {
    usedPercent: 15,
    windowMinutes: 10080,
    resetsAt: Date.now() + 86400000,
    resetDescription: null
  }
}
type FixtureOptions = {
  /** The selected account still lists a login, but its usage read reports it signed out. */
  signInAgain?: boolean
  /** Press the card's Sign in button and hold the sign-in open. */
  busy?: boolean
  /** Highlight a signed-out row from its label side or from its Sign in. */
  highlight?: 'row' | 'signIn'
}
const SIGN_IN_AGAIN_EMAILS: Record<string, string> = {
  selected: 'alex@example.com',
  usable: 'sam@example.com',
  stale: 'riley@example.com',
  team: 'jordan@example.com'
}
function fixture(
  width = 520,
  wsl = false,
  { signInAgain = false, busy = false, highlight }: FixtureOptions = {}
) {
  const account = (
    id: string,
    extra: Partial<ClaudeManagedAccountSummary> = {}
  ): ClaudeManagedAccountSummary => ({
    id,
    email: signInAgain ? SIGN_IN_AGAIN_EMAILS[id] : 'jinjing@example.com',
    organizationUuid: 'org-a1b2',
    organizationName: 'Acme',
    managedAuthRuntime: wsl ? 'wsl' : 'host',
    wslDistro: wsl ? 'Ubuntu' : null,
    authMethod: 'subscription-oauth',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    ...extra
  })
  const accounts = [
    account('selected', signInAgain ? {} : { needsSignIn: true }),
    account('usable', { updatedAt: 3 }),
    account('stale', { needsSignIn: true }),
    account('team', { organizationUuid: 'org-c3d4', organizationName: null })
  ]
  const state: ClaudeRateLimitAccountsState = {
    accounts,
    activeAccountId: wsl ? null : 'selected',
    activeAccountIdsByRuntime: {
      host: wsl ? null : 'selected',
      wsl: wsl ? { Ubuntu: 'selected' } : {}
    }
  }
  return defineFixture({
    width,
    store: {
      settings: {
        ...getDefaultSettings('/home/fixture'),
        claudeManagedAccounts: accounts.map((a) => ({
          ...a,
          managedAuthPath: `/home/fixture/${a.id}`
        })),
        activeClaudeManagedAccountId: state.activeAccountId,
        activeClaudeManagedAccountIdsByRuntime: state.activeAccountIdsByRuntime!
      },
      rateLimits: createEmptyRateLimitState({
        claude,
        claudeTarget: wsl
          ? { runtime: 'wsl', wslDistro: 'Ubuntu' }
          : { runtime: 'host', wslDistro: null },
        inactiveClaudeAccounts: [
          { accountId: 'usable', rateLimits: usage, updatedAt: Date.now(), isFetching: false }
        ]
      }),
      fetchInactiveClaudeAccountUsage: async () => {}
    },
    setup: () => {
      window.api.claudeAccounts.list = async () => state
      window.api.codexAccounts.list = async () => ({ accounts: [], activeAccountId: null })
      // Why never settle: the busy capture holds the sign-in mid-flight.
      window.api.claudeAccounts.reauthenticate = () => new Promise(() => {})
    },
    render: () => (
      <div className="flex h-[720px] items-end bg-background p-3">
        <ClaudeSwitcherForOwner
          claude={claude}
          iconOnly={false}
          owner={{ target: { kind: 'local' }, wslHostDistro: wsl ? 'Ubuntu' : null }}
          ownerUsage={{
            owner: { target: { kind: 'local' }, wslHostDistro: wsl ? 'Ubuntu' : null },
            rateLimits: useAppStore.getState().rateLimits,
            accounts: null,
            remoteOwner: null,
            refreshRemote: null
          }}
        />
      </div>
    ),
    interact: async (frame) => {
      frame
        .querySelector<HTMLButtonElement>('button[aria-label]')
        ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      if (highlight) {
        await new Promise((resolve) => setTimeout(resolve, 300))
        const signIn = [
          ...document.querySelectorAll<HTMLElement>('[role="menu"] [aria-label^="Sign in:"]')
        ].at(-1)
        const row = signIn?.parentElement?.parentElement
        ;(highlight === 'row'
          ? row?.querySelector<HTMLElement>('[role="menuitem"]')
          : signIn
        )?.focus()
      }
      if (!busy) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
      document
        .querySelector<HTMLButtonElement>('[role="menu"] button[aria-label^="Sign in: alex"]')
        ?.click()
    }
  })
}
export const duplicate = fixture()
export const narrow = fixture(360)
export const wsl = fixture(520, true)
export const signInAgain = fixture(520, false, { signInAgain: true })
export const signInAgainBusy = fixture(520, false, { signInAgain: true, busy: true })
export const signedOutRowHover = fixture(520, false, { signInAgain: true, highlight: 'row' })
export const signedOutSignInHover = fixture(520, false, { signInAgain: true, highlight: 'signIn' })
export const narrowSignedOutRowHover = fixture(300, false, { signInAgain: true, highlight: 'row' })

const RESET_FUTURE_EARLY = Date.parse('2026-12-20T00:00:00Z')
const RESET_FUTURE_LATE = Date.parse('2027-01-04T00:00:00Z')

function resetFixture(
  options: { multi?: boolean; openConfirm?: boolean; failOnce?: boolean } = {}
) {
  const { multi = false, openConfirm = false, failOnce = false } = options
  const grants = multi
    ? [
        {
          id: 'g_sess',
          kind: 'session' as const,
          resetsLeft: 2,
          endsAt: RESET_FUTURE_EARLY,
          clears: ['five_hour' as const]
        },
        {
          id: 'g_full',
          kind: 'full' as const,
          resetsLeft: 1,
          endsAt: RESET_FUTURE_LATE,
          clears: ['five_hour' as const, 'seven_day' as const]
        },
        {
          id: 'g_fable',
          kind: 'fable' as const,
          resetsLeft: 1,
          endsAt: RESET_FUTURE_LATE,
          clears: ['seven_day_overage_included' as const]
        }
      ]
    : [
        {
          id: 'g_sess',
          kind: 'session' as const,
          resetsLeft: 2,
          endsAt: RESET_FUTURE_EARLY,
          clears: ['five_hour' as const]
        }
      ]
  const limitedClaude: ProviderRateLimits = {
    provider: 'claude',
    status: 'ok',
    error: null,
    session: {
      usedPercent: 100,
      windowMinutes: 300,
      resetsAt: Date.now() + 100 * 60_000,
      resetDescription: null
    },
    weekly: {
      usedPercent: 62,
      windowMinutes: 10080,
      resetsAt: Date.now() + 4 * 86400_000,
      resetDescription: null
    },
    fableWeekly: {
      usedPercent: 30,
      windowMinutes: 10080,
      resetsAt: Date.now() + 4 * 86400_000,
      resetDescription: null
    },
    planType: 'Max',
    rateLimitResetCredits: { availableCount: multi ? 4 : 2, nextExpiresAt: RESET_FUTURE_EARLY },
    claudeResetGrants: { grants, exhausted: ['five_hour'] },
    updatedAt: Date.now()
  }
  const accounts: ClaudeManagedAccountSummary[] = [
    {
      id: 'personal',
      email: 'Personal Max',
      displayName: 'Personal Max',
      organizationUuid: 'org-a1b2',
      organizationName: 'Acme',
      managedAuthRuntime: 'host',
      wslDistro: null,
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 2,
      lastAuthenticatedAt: 2
    },
    {
      id: 'team',
      email: 'Team Pro',
      displayName: 'Team Pro',
      organizationUuid: 'org-c3d4',
      organizationName: 'Workspace',
      managedAuthRuntime: 'host',
      wslDistro: null,
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
  ]
  const state: ClaudeRateLimitAccountsState = {
    accounts,
    activeAccountId: 'personal',
    activeAccountIdsByRuntime: { host: 'personal', wsl: {} }
  }
  const rateLimits = createEmptyRateLimitState({
    claude: limitedClaude,
    claudeTarget: { runtime: 'host', wslDistro: null },
    inactiveClaudeAccounts: [
      { accountId: 'team', rateLimits: usage, updatedAt: Date.now(), isFetching: false }
    ]
  })
  return defineFixture({
    width: 520,
    store: {
      settings: {
        ...getDefaultSettings('/home/fixture'),
        claudeManagedAccounts: accounts.map((a) => ({
          ...a,
          managedAuthPath: `/home/fixture/${a.id}`
        })),
        activeClaudeManagedAccountId: 'personal',
        activeClaudeManagedAccountIdsByRuntime: { host: 'personal', wsl: {} }
      },
      rateLimits,
      fetchInactiveClaudeAccountUsage: async () => {},
      redeemClaudeResetGrant: async () => (failOnce ? 'failed' : 'reset')
    },
    setup: () => {
      window.api.claudeAccounts.list = async () => state
      window.api.codexAccounts.list = async () => ({ accounts: [], activeAccountId: null })
    },
    render: () => (
      <div className="flex h-[720px] items-end bg-background p-3">
        <ClaudeSwitcherForOwner
          claude={limitedClaude}
          iconOnly={false}
          owner={{ target: { kind: 'local' }, wslHostDistro: null }}
          ownerUsage={{
            owner: { target: { kind: 'local' }, wslHostDistro: null },
            rateLimits,
            accounts: null,
            remoteOwner: null,
            refreshRemote: null
          }}
        />
      </div>
    ),
    interact: async (frame) => {
      frame
        .querySelector<HTMLButtonElement>('button[aria-label]')
        ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      if (!openConfirm && !failOnce) {
        return
      }
      for (let i = 0; i < 40; i += 1) {
        const btn = Array.from(frame.ownerDocument.querySelectorAll('button')).find(
          (b) => b.textContent === 'Use reset'
        )
        if (btn) {
          btn.click()
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      if (!failOnce) {
        return
      }
      for (let i = 0; i < 40; i += 1) {
        const confirm = Array.from(
          frame.ownerDocument.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
        ).find((b) => b.textContent?.includes('Use reset'))
        if (confirm) {
          confirm.click()
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
    }
  })
}

export const resetLimitedOneKind = resetFixture()
export const resetConfirmOneKind = resetFixture({ openConfirm: true })
export const resetConfirmMultiKind = resetFixture({ multi: true, openConfirm: true })
export const resetFailedRetry = resetFixture({ failOnce: true })
