import { describe, expect, it } from 'vitest'
import { decodeAccountsSnapshot } from './accounts-snapshot'
import { resolveAntigravityAccountView } from './antigravity-account-usage-view'
import type { AntigravityAccountState } from './provider-account-operations'
import { getOtherUsageProviders } from './usage/usage-selectors'
import { resolveUsageWindowRows } from './usage/usage-window-rows'
import { selectHomeUsageSections } from '../home/tabs/home-usage-cards'
import type { Translate } from '../i18n/mobile-i18n'

const identityTranslate: Translate = (_key, fallback) => fallback ?? ''

function agyLimits(
  overrides: Record<string, unknown> = {},
  usageMetadata: Record<string, unknown> | undefined = { source: 'cli' }
) {
  return {
    provider: 'antigravity',
    session: {
      usedPercent: 0,
      windowMinutes: 300,
      resetsAt: 1_800_000_000_000,
      resetDescription: null
    },
    weekly: {
      usedPercent: 57,
      windowMinutes: 10_080,
      resetsAt: 1_800_300_000_000,
      resetDescription: null
    },
    buckets: [
      {
        name: 'Gemini Models · Weekly',
        group: 'Gemini Models',
        windowName: 'Weekly',
        usedPercent: 57,
        windowMinutes: 10_080,
        resetsAt: 1_800_300_000_000,
        resetDescription: null
      },
      {
        name: 'Gemini Models · Five Hour',
        group: 'Gemini Models',
        windowName: 'Five Hour',
        usedPercent: 0,
        windowMinutes: 300,
        resetsAt: 1_800_000_000_000,
        resetDescription: null
      },
      {
        name: 'Claude and GPT models · Weekly',
        group: 'Claude and GPT models',
        windowName: 'Weekly',
        usedPercent: 16,
        windowMinutes: 10_080,
        resetsAt: 1_800_500_000_000,
        resetDescription: null
      }
    ],
    updatedAt: 10_000,
    error: null,
    status: 'ok',
    ...(usageMetadata ? { usageMetadata } : {}),
    ...overrides
  }
}

function makeSnapshot({
  antigravity = agyLimits(),
  antigravityAccounts = [],
  antigravityTarget = { runtime: 'host', wslDistro: null }
}: {
  antigravity?: unknown
  antigravityAccounts?: unknown[]
  antigravityTarget?: { runtime: 'host' | 'wsl'; wslDistro: string | null }
} = {}) {
  return decodeAccountsSnapshot({
    claude: { accounts: [], activeAccountId: null },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: null,
      codex: null,
      antigravity,
      antigravityTarget,
      antigravityAccounts,
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  })
}

function makeListedState(
  overrides: Partial<AntigravityAccountState> = {}
): AntigravityAccountState {
  return {
    accounts: [
      { id: 'acc-1', email: 'one@example.com' },
      { id: 'acc-2', email: 'two@example.com' }
    ],
    activeAccountId: 'acc-1',
    selectedAccountId: 'acc-1',
    currentAccount: {},
    ...overrides
  }
}

describe('resolveAntigravityAccountView', () => {
  it('keeps unread macOS live buckets visible in Home Usage and Other agents without misattributing to a saved row', () => {
    const snap = makeSnapshot({
      antigravity: agyLimits({}, { source: 'cli', account: { id: null, email: null } }),
      antigravityAccounts: [
        {
          accountId: 'acc-1',
          email: 'one@example.com',
          active: false,
          selected: true,
          rateLimits: null
        }
      ]
    })
    const view = resolveAntigravityAccountView({
      listedState: makeListedState({
        accounts: [{ id: 'acc-1', email: 'one@example.com' }],
        activeAccountId: null,
        selectedAccountId: 'acc-1',
        currentAccount: { unread: true }
      }),
      snapshot: snap,
      pendingSwitch: null
    })

    expect(view.showsLiveInSection).toBe(false)
    expect(view.changed).toBe(false)
    expect(view.rows).toEqual([
      {
        id: 'acc-1',
        email: 'one@example.com',
        active: false,
        current: false,
        note: null,
        usage: { kind: 'none' }
      }
    ])
    expect(getOtherUsageProviders(snap).map((p) => p.provider)).toEqual(['antigravity'])

    const homeCards = selectHomeUsageSections(snap)[0]?.cards ?? []
    expect(homeCards.map((card) => card.provider)).toEqual(['antigravity'])
    expect(
      resolveUsageWindowRows(
        homeCards[0]?.limits ?? null,
        1_799_000_000_000,
        identityTranslate
      ).map((r) => ({
        label: r.label,
        usedPercent: r.window?.usedPercent
      }))
    ).toEqual([
      { label: 'Gemini · 5h', usedPercent: 0 },
      { label: 'Gemini · 7d', usedPercent: 57 },
      { label: 'Claude/GPT · 7d', usedPercent: 16 }
    ])
  })

  it('reconciles external switches and delayed verification from antigravityAccounts and suppresses stale drift notes', () => {
    const cachedAcc1 = agyLimits({
      weekly: { usedPercent: 80, windowMinutes: 10_080, resetsAt: null, resetDescription: null }
    })
    const liveAcc2 = agyLimits({}, { account: { id: 'acc-2', email: 'two@example.com' } })
    const snap = makeSnapshot({
      antigravity: liveAcc2,
      antigravityAccounts: [
        { accountId: 'acc-1', email: 'one@example.com', active: false, rateLimits: cachedAcc1 },
        {
          accountId: 'acc-2',
          email: 'two@example.com',
          active: true,
          selected: true,
          rateLimits: null
        }
      ]
    })
    const view = resolveAntigravityAccountView({
      listedState: makeListedState({
        activeAccountId: null,
        selectedAccountId: 'acc-1',
        restoresSelectionAtLaunch: true,
        currentAccount: null
      }),
      snapshot: snap,
      pendingSwitch: null
    })

    expect(view.showsLiveInSection).toBe(true)
    expect(view.changed).toBe(false)
    expect(view.rows[0]).toMatchObject({
      id: 'acc-1',
      active: false,
      note: null,
      usage: { kind: 'cached' }
    })
    expect(view.rows[1]).toMatchObject({
      id: 'acc-2',
      active: true,
      current: true,
      note: null,
      usage: { kind: 'live' }
    })
  })

  it('never misattributes malformed, unattributed, mismatched, or unverifiable readings to a saved row', () => {
    const cachedAcc1 = agyLimits({ updatedAt: 5_000 })
    const cases = [
      { label: 'explicit null account id', metadata: { account: { id: null, email: null } } },
      { label: 'malformed account stamp', metadata: { account: { id: 123 } } },
      {
        label: 'mismatched account id',
        metadata: { account: { id: 'acc-2', email: 'two@example.com' } }
      },
      {
        label: 'unverifiableOwner true',
        metadata: { account: { id: 'acc-1', email: 'one@example.com' }, unverifiableOwner: true }
      },
      {
        label: 'malformed unverifiableOwner',
        metadata: { account: { id: 'acc-1', email: 'one@example.com' }, unverifiableOwner: 'yes' }
      }
    ]

    for (const testCase of cases) {
      const snap = makeSnapshot({
        antigravity: agyLimits({}, testCase.metadata),
        antigravityAccounts: [
          {
            accountId: 'acc-1',
            email: 'one@example.com',
            active: true,
            selected: true,
            rateLimits: cachedAcc1
          }
        ]
      })
      const view = resolveAntigravityAccountView({
        listedState: makeListedState({ activeAccountId: 'acc-1' }),
        snapshot: snap,
        pendingSwitch: null
      })

      expect(view.showsLiveInSection, testCase.label).toBe(false)
      expect(view.rows[0]?.usage.kind, testCase.label).toBe(
        testCase.label.includes('unverifiableOwner') ? 'none' : 'cached'
      )
    }
  })

  it('allows legacy unstamped readings to follow a verified active row and falls back when a newer roster has no active account', () => {
    const legacySnap = makeSnapshot({
      antigravity: agyLimits({}, { source: 'cli' }),
      antigravityAccounts: []
    })
    const legacyView = resolveAntigravityAccountView({
      listedState: makeListedState({ activeAccountId: 'acc-1' }),
      snapshot: legacySnap,
      pendingSwitch: null
    })
    expect(legacyView.showsLiveInSection).toBe(true)
    expect(legacyView.rows[0]?.usage.kind).toBe('live')

    const signedOutRosterSnap = makeSnapshot({
      antigravity: agyLimits({}, { source: 'cli' }),
      antigravityAccounts: [
        { accountId: 'acc-1', email: 'one@example.com', active: false, rateLimits: null }
      ]
    })
    const signedOutView = resolveAntigravityAccountView({
      listedState: makeListedState({ activeAccountId: 'acc-1' }),
      snapshot: signedOutRosterSnap,
      pendingSwitch: null
    })
    expect(signedOutView.showsLiveInSection).toBe(false)
    expect(signedOutView.rows[0]?.active).toBe(false)
  })

  it('protects a mobile switch from the pre-switch stream snapshot without attributing the old account reading', () => {
    const cachedAcc2 = agyLimits({ updatedAt: 4_000 })
    const snap = makeSnapshot({
      antigravity: agyLimits({}, { account: { id: 'acc-1', email: 'one@example.com' } }),
      antigravityAccounts: [
        {
          accountId: 'acc-1',
          email: 'one@example.com',
          active: true,
          selected: true,
          rateLimits: null
        },
        { accountId: 'acc-2', email: 'two@example.com', active: false, rateLimits: cachedAcc2 }
      ]
    })
    const view = resolveAntigravityAccountView({
      listedState: makeListedState({ activeAccountId: 'acc-2', selectedAccountId: 'acc-2' }),
      snapshot: snap,
      pendingSwitch: { targetId: 'acc-2', priorStreamActiveId: 'acc-1' }
    })

    expect(view.rows[0]?.active).toBe(false)
    expect(view.rows[1]?.active).toBe(true)
    expect(view.rows[1]?.usage.kind).toBe('cached')
    expect(view.showsLiveInSection).toBe(false)
  })

  it('requests a list refresh and keeps live usage in Other agents when an active streamed account is missing from the cached list', () => {
    const snap = makeSnapshot({
      antigravity: agyLimits({}, { account: { id: 'acc-new', email: 'new@example.com' } }),
      antigravityAccounts: [
        {
          accountId: 'acc-new',
          email: 'new@example.com',
          active: true,
          selected: true,
          rateLimits: null
        }
      ]
    })
    const view = resolveAntigravityAccountView({
      listedState: makeListedState({ activeAccountId: 'acc-1' }),
      snapshot: snap,
      pendingSwitch: null
    })

    expect(view.showsLiveInSection).toBe(false)
    expect(view.missingActiveAccountId).toBe('acc-new')
  })

  it('surfaces a row-level fetching state when the active row is fetching with no windows yet', () => {
    const fetchingSnap = makeSnapshot({
      antigravity: {
        provider: 'antigravity',
        session: null,
        weekly: null,
        updatedAt: 0,
        error: null,
        status: 'fetching'
      },
      antigravityAccounts: [
        {
          accountId: 'acc-1',
          email: 'one@example.com',
          active: true,
          selected: true,
          rateLimits: null
        }
      ]
    })
    const view = resolveAntigravityAccountView({
      listedState: makeListedState({ activeAccountId: 'acc-1' }),
      snapshot: fetchingSnap,
      pendingSwitch: null
    })

    expect(view.showsLiveInSection).toBe(false)
    expect(view.rows[0]?.usage).toEqual({ kind: 'fetching' })
  })

  it('reconciles custom Antigravity display names from streamed snapshots including clears', () => {
    const renamedSnap = makeSnapshot({
      antigravityAccounts: [
        {
          accountId: 'acc-1',
          email: 'one@example.com',
          displayName: 'Work Pro',
          active: true,
          selected: true,
          rateLimits: null
        },
        {
          accountId: 'acc-2',
          email: 'two@example.com',
          active: false,
          rateLimits: null
        }
      ]
    })
    const renamedView = resolveAntigravityAccountView({
      listedState: makeListedState({
        accounts: [
          { id: 'acc-1', email: 'one@example.com' },
          { id: 'acc-2', email: 'two@example.com', displayName: 'Stale Name' }
        ]
      }),
      snapshot: renamedSnap,
      pendingSwitch: null
    })

    expect(renamedView.rows[0]?.displayName).toBe('Work Pro')
    expect(renamedView.rows[1]?.displayName).toBeUndefined()
  })
})
