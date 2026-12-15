import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { LegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS,
  usageLimitStopWithdrawal,
  type NativeChatUsageLimitCut
} from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import {
  usageLimitAccountSources,
  withSavedAccounts
} from '../../../runtime/agent-session/installation/usage-limit-account-usage'
import { indexAccountUsageObservations } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { cancelsCut } from './structured-agent-session-usage-limit-disposition'
import { isOptionalUsageLimitContinueCancel } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'

const HIT: LegacyAgentSessionAccountHome = { variable: 'CODEX_HOME', path: '/homes/spent' }
const NEXT: LegacyAgentSessionAccountHome = { variable: 'CODEX_HOME', path: '/homes/next' }
const ENDED = 1_000_000
const SWITCHED = ENDED + 60_000
// A cut whose reset the provider never said.
const CUT: NativeChatUsageLimitCut & { fence: number } = {
  turnItemId: 'turn-1',
  turnEndedAt: ENDED,
  fence: 3
}

function attributed(current: LegacyAgentSessionAccountHome, reading: ProviderRateLimits | null) {
  const holds = new UsageLimitAccountHolds(undefined, () => true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        launchedAccount: { fence: 3, accountHome: HIT },
        lease: { runtimeFence: 3 }
      })
    },
    launchAccountHome: async () => current,
    usageLimitAutoContinue: {
      accountUsage: async () => ({
        scope: current.path,
        account: { key: current.path, read: () => reading, refresh: () => true }
      })
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  return holds.attribute('chat', host, CUT, SWITCHED).then(() => holds)
}

const reading = (session: { usedPercent: number; resetsAt: number }): ProviderRateLimits => ({
  provider: 'codex',
  session: { ...session, windowMinutes: 300, resetDescription: null },
  weekly: null,
  updatedAt: SWITCHED + 5_000,
  error: null,
  status: 'ok'
})

it('continues an unknown-reset cut once the chat moved to an account with room', async () => {
  const holds = await attributed(NEXT, reading({ usedPercent: 10, resetsAt: SWITCHED + 3_600_000 }))
  const cut = holds.withSwitchReset('chat', CUT)
  expect(cut.resetsAt).toBe(SWITCHED)
  expect(holds.schedulable('chat', cut, SWITCHED + 20_000)).toBe(true)
  expect(holds.ready('chat', { ...cut, resetsAt: SWITCHED }, SWITCHED + 20_000)).toBe(true)
})

it('holds it while the account it moved to is spent too', async () => {
  const spentUntil = SWITCHED + 3_600_000
  const holds = await attributed(NEXT, reading({ usedPercent: 100, resetsAt: spentUntil }))
  const cut = { ...holds.withSwitchReset('chat', CUT), resetsAt: SWITCHED }
  expect(holds.ready('chat', cut, SWITCHED + 20_000)).toBe(false)
  expect(holds.verdict('chat', cut, SWITCHED + 20_000).resetsAt).toBe(spentUntil)
})

it('does not use an old-account reading after a moved chat changes reading source', async () => {
  let current = true
  const holds = new UsageLimitAccountHolds()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        launchedAccount: { fence: 3, accountHome: HIT },
        lease: { runtimeFence: 3 }
      })
    },
    launchAccountHome: async () => NEXT,
    usageLimitAutoContinue: {
      accountUsage: async () => ({
        scope: NEXT.path,
        account: {
          key: NEXT.path,
          read: () => (current ? reading({ usedPercent: 0, resetsAt: SWITCHED }) : null),
          refresh: () => true
        }
      })
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  await holds.attribute('chat', host, CUT, SWITCHED)
  current = false
  const cut = { ...holds.withSwitchReset('chat', CUT), resetsAt: SWITCHED }
  expect(holds.ready('chat', cut, SWITCHED + 20_000)).toBe(false)
})

it('keeps stale known spending on a moved account past the reading wait', async () => {
  const holds = new UsageLimitAccountHolds(undefined, () => true)
  const exhausted = {
    ...reading({ usedPercent: 100, resetsAt: SWITCHED + 3_600_000 }),
    updatedAt: ENDED - 1
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        launchedAccount: { fence: 3, accountHome: HIT },
        lease: { runtimeFence: 3 }
      })
    },
    launchAccountHome: async () => NEXT,
    usageLimitAutoContinue: {
      accountUsage: async () => ({
        scope: NEXT.path,
        account: { key: NEXT.path, read: () => exhausted, refresh: () => false }
      })
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  await holds.attribute('chat', host, CUT, SWITCHED)
  const cut = { ...holds.withSwitchReset('chat', CUT), resetsAt: SWITCHED }
  expect(holds.ready('chat', cut, SWITCHED + 135_000)).toBe(false)
})

it('does not let later spending revive an expired moved cut', async () => {
  const overdue = SWITCHED + NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS + 5_000
  const holds = await attributed(NEXT, {
    ...reading({ usedPercent: 100, resetsAt: overdue + 3_600_000 }),
    updatedAt: overdue
  })
  const cut = holds.withSwitchReset('chat', CUT)
  expect(holds.schedulable('chat', cut, overdue)).toBe(false)
})

it('releases a moved chat from picker room that arrived after its turn before the sweep', async () => {
  const room = {
    ...reading({ usedPercent: 0, resetsAt: SWITCHED + 3_600_000 }),
    updatedAt: ENDED + 1
  }
  const holds = await attributed(NEXT, room)
  const cut = { ...holds.withSwitchReset('chat', CUT), resetsAt: SWITCHED }
  expect(holds.verdict('chat', cut, SWITCHED).resetsAt).toBe(ENDED + 1)
  expect(holds.ready('chat', cut, SWITCHED)).toBe(true)
})

it('does not backdate an approved switch to a reading that predates its turn', async () => {
  const room = {
    ...reading({ usedPercent: 0, resetsAt: SWITCHED + 3_600_000 }),
    updatedAt: ENDED - 1
  }
  const holds = await attributed(NEXT, room)
  const cut = { ...holds.withSwitchReset('chat', CUT), resetsAt: SWITCHED }
  expect(holds.verdict('chat', cut, SWITCHED).resetsAt).toBe(SWITCHED)
  expect(holds.ready('chat', cut, SWITCHED)).toBe(true)
})

it('leaves an unknown reset unknown when the chat never moved accounts', async () => {
  const holds = await attributed(HIT, reading({ usedPercent: 10, resetsAt: SWITCHED + 3_600_000 }))
  const cut = holds.withSwitchReset('chat', CUT)
  expect(cut.resetsAt).toBeUndefined()
  expect(holds.schedulable('chat', cut, SWITCHED + 20_000)).toBe(false)
})

it("a person's Stop withdraws the continue a switch gives an unknown-reset cut", async () => {
  const holds = await attributed(NEXT, reading({ usedPercent: 10, resetsAt: SWITCHED + 3_600_000 }))
  // What the Stop records, read from the journal's own cut (no switch time is kept there).
  const withdrawal = usageLimitStopWithdrawal(CUT)
  expect(isOptionalUsageLimitContinueCancel(withdrawal)).toBe(true)
  expect(cancelsCut(withdrawal, holds.withSwitchReset('chat', CUT))).toBe(true)
})

it('asks once for 100 resetless relaunched chats on the same account', async () => {
  const holds = new UsageLimitAccountHolds()
  let asked = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        launchedAccount: { fence: 4, accountHome: NEXT },
        lease: { runtimeFence: 4 }
      })
    },
    launchAccountHome: async () => NEXT,
    usageLimitAutoContinue: {
      accountUsage: async () => ({
        scope: 'shared-account',
        bootstrap: () => (++asked, true)
      })
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  for (let index = 0; index < 100; index += 1) {
    const id = `chat-${index}`
    await holds.attribute(id, host, CUT, SWITCHED)
    holds.askForRelaunchRoom(id, holds.withSwitchReset(id, CUT))
  }
  expect(asked).toBe(0)
})

it('does not invoke switch-only bootstrap on relaunch room checks', async () => {
  const holds = new UsageLimitAccountHolds()
  let asked = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        launchedAccount: { fence: 4, accountHome: NEXT },
        lease: { runtimeFence: 4 }
      })
    },
    launchAccountHome: async () => NEXT,
    usageLimitAutoContinue: {
      accountUsage: async () => ({
        scope: 'retry-account',
        bootstrap: () => ++asked > 1
      })
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  await holds.attribute('chat', host, CUT, SWITCHED)
  const cut = holds.withSwitchReset('chat', CUT)
  holds.askForRelaunchRoom('chat', cut)
  holds.askForRelaunchRoom('chat', cut)
  holds.askForRelaunchRoom('chat', cut)
  expect(asked).toBe(0)
})

it('uses an existing account selection reading without starting another read', async () => {
  const holds = new UsageLimitAccountHolds()
  let asked = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        launchedAccount: { fence: 4, accountHome: NEXT },
        lease: { runtimeFence: 4 }
      })
    },
    launchAccountHome: async () => NEXT,
    usageLimitAutoContinue: {
      accountUsage: async () => ({
        scope: 'selected-account',
        account: {
          key: 'selected-account',
          read: () => reading({ usedPercent: 0, resetsAt: SWITCHED }),
          refresh: () => (++asked, true)
        }
      })
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  await holds.attribute('chat', host, CUT, SWITCHED)
  holds.askForRelaunchRoom('chat', holds.withSwitchReset('chat', CUT), SWITCHED + 5_000)
  expect(asked).toBe(0)
})

it('holds a relaunched cut with a known reset on spending read before that reset', async () => {
  const resetsAt = SWITCHED + 60_000
  const spentUntil = resetsAt + 3_600_000
  const holds = new UsageLimitAccountHolds()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        launchedAccount: { fence: 4, accountHome: NEXT },
        lease: { runtimeFence: 4 }
      })
    },
    launchAccountHome: async () => NEXT,
    usageLimitAutoContinue: {
      accountUsage: async () => ({
        scope: NEXT.path,
        account: {
          key: NEXT.path,
          read: () => reading({ usedPercent: 100, resetsAt: spentUntil }),
          refresh: () => true
        }
      })
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  const cut = { ...CUT, resetsAt }
  await holds.attribute('chat', host, cut, SWITCHED)
  expect(holds.verdict('chat', cut, resetsAt + 200_000).resetsAt).toBe(spentUntil)
  expect(holds.ready('chat', cut, resetsAt + 200_000)).toBe(false)
})

it('releases a relaunched known-reset cut on room read after earlier unknown spending', async () => {
  const resetsAt = SWITCHED + 3_600_000
  let current: ProviderRateLimits = {
    ...reading({ usedPercent: 100, resetsAt }),
    session: { usedPercent: 100, windowMinutes: 300, resetsAt: null, resetDescription: null },
    updatedAt: ENDED - 10_000
  }
  const holds = new UsageLimitAccountHolds()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        launchedAccount: { fence: 4, accountHome: NEXT },
        lease: { runtimeFence: 4 }
      })
    },
    launchAccountHome: async () => NEXT,
    usageLimitAutoContinue: {
      accountUsage: async () => ({
        scope: NEXT.path,
        account: { key: NEXT.path, read: () => current, refresh: () => true }
      })
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  const cut = { ...CUT, resetsAt }
  await holds.attribute('chat', host, cut, SWITCHED)
  expect(holds.ready('chat', cut, SWITCHED + 60_000)).toBe(false)
  current = { ...reading({ usedPercent: 10, resetsAt }), updatedAt: SWITCHED + 120_000 }
  expect(holds.verdict('chat', cut, SWITCHED + 130_000)).toMatchObject({
    resetsAt: SWITCHED + 120_000,
    unknownReset: false
  })
  expect(holds.ready('chat', cut, SWITCHED + 140_000)).toBe(true)
})

it.each([
  ['moved', 3, HIT],
  ['relaunched', 4, NEXT]
] as const)(
  'a live-session spent reading holds a %s cut only to a reset it names',
  async (_, fence, launched) => {
    const resetsAt = SWITCHED + 60_000
    const spentUntil = resetsAt + 3_600_000
    let current: ProviderRateLimits = {
      ...reading({ usedPercent: 100, resetsAt }),
      session: { usedPercent: 100, windowMinutes: 300, resetsAt: null, resetDescription: null },
      usageMetadata: { source: 'live-session' }
    }
    const attribute = async () => {
      const holds = new UsageLimitAccountHolds()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
      const host = {
        store: {
          getRecord: () => ({
            provider: 'codex',
            location: { wslDistro: null },
            launchedAccount: { fence, accountHome: launched },
            lease: { runtimeFence: fence }
          })
        },
        launchAccountHome: async () => NEXT,
        usageLimitAutoContinue: {
          accountUsage: async () => ({
            scope: NEXT.path,
            account: { key: NEXT.path, read: () => current, refresh: () => false }
          })
        }
      } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
      await holds.attribute('chat', host, { ...CUT, resetsAt }, SWITCHED)
      return { holds, cut: holds.withSwitchReset('chat', { ...CUT, resetsAt }) }
    }
    const unknown = await attribute()
    expect(unknown.holds.ready('chat', unknown.cut, resetsAt + 200_000)).toBe(true)
    current = { ...current, session: { ...current.session!, resetsAt: spentUntil } }
    const known = await attribute()
    expect(known.holds.ready('chat', known.cut, resetsAt + 200_000)).toBe(false)
    expect(known.holds.verdict('chat', known.cut, resetsAt + 200_000).resetsAt).toBe(spentUntil)
  }
)

it('keeps a manual selection on its original schedule when the only room reading is older than a day', async () => {
  const now = ENDED + 3 * NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS
  let refreshes = 0
  const holds = new UsageLimitAccountHolds()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        launchedAccount: { fence: 3, accountHome: HIT },
        lease: { runtimeFence: 3 }
      })
    },
    launchAccountHome: async () => NEXT,
    usageLimitAutoContinue: {
      accountUsage: async () => ({
        scope: NEXT.path,
        account: {
          key: NEXT.path,
          read: () => ({
            ...reading({ usedPercent: 10, resetsAt: now + 3_600_000 }),
            updatedAt: now - NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS - 3_600_000
          }),
          refresh: () => (++refreshes, true)
        }
      })
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  const limited = { ...CUT, resetsAt: now + 3_600_000 }
  await holds.attribute('chat', host, limited, now)
  const cut = holds.withSwitchReset('chat', limited)
  expect(holds.schedulable('chat', cut, now + 20_000)).toBe(true)
  expect(holds.ready('chat', cut, now + 20_000)).toBe(false)
  expect(refreshes).toBe(0)
})

it('immediate wake runs only for automatic switches or approved manual wakes, and blocks unusable/open-work/switch-back', async () => {
  const resetsAt = SWITCHED + 3_600_000
  const limited = { ...CUT, resetsAt }
  let currentHome = NEXT
  let launchedFence = 3
  let openWork = false
  let floor = 0
  const accounts = {
    activeClaudeManagedAccountId: 'acct-b',
    claudeManagedAccounts: [
      { id: 'acct-a', email: 'work@example.test', lastAuthenticatedAt: ENDED - 10_000 },
      { id: 'acct-b', email: 'personal@example.test', lastAuthenticatedAt: ENDED - 10_000 }
    ]
  }
  let settings: Record<string, unknown> = accounts
  let cachedUsage: ReadonlyMap<string, ProviderRateLimits> | undefined
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => null,
      usageReading: () => null,
      requestUsageReading: () => false,
      cachedAccountUsage: () => cachedUsage ?? new Map()
    }),
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({})
  })
  const run = async (wake?: 'auto' | 'manual', cut: typeof CUT = limited) => {
    const holds = new UsageLimitAccountHolds(
      async () => openWork,
      () => wake === 'auto'
    )
    if (wake === 'manual') {
      holds.approveManualWake('chat')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
    const host = {
      store: {
        getRecord: () => ({
          provider: 'claude',
          location: { wslDistro: null },
          launchedAccount: { fence: launchedFence, accountHome: HIT },
          lease: { runtimeFence: launchedFence }
        })
      },
      launchAccountHome: async () => currentHome,
      usageLimitAutoContinue: {
        isEnabled: () => true,
        automaticSwitchAdapters: new Map([['claude', { after: () => floor }]]),
        accountWitness: sources.accountWitness,
        usableStartAccount: sources.usableStartAccount
      }
    } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
    await holds.attribute('chat', host, cut, SWITCHED)
    return holds
  }
  let state = await run()
  expect(state.ready('chat', limited, SWITCHED)).toBe(false)

  expect(state.verdict('chat', limited, SWITCHED).resetsAt).toBe(resetsAt)
  expect(state.ready('chat', limited, SWITCHED + 180_000)).toBe(false)

  state = await run('auto')
  expect(state.ready('chat', limited, SWITCHED)).toBe(true)

  // A pending switched chat cannot follow a manual pick after switching is disabled.
  floor = Infinity
  const pending = await run('auto', CUT)
  expect(pending.withSwitchReset('chat', CUT).resetsAt).toBeUndefined()
  state = await run('auto')
  expect(state.verdict('chat', limited, SWITCHED).resetsAt).toBe(resetsAt)
  expect(state.ready('chat', limited, SWITCHED + 180_000)).toBe(false)
  floor = 0
  state = await run('manual')
  expect(state.ready('chat', limited, SWITCHED)).toBe(true)

  // Paused target B: still usable when manually selected and approved.
  settings = { ...settings, pausedAccounts: { claude: ['acct-b'] } }
  state = await run('manual')
  expect(state.ready('chat', limited, SWITCHED)).toBe(true)

  // Relaunched cut (fence 4 > cut fence 3) on A with usable B: ready immediately once approved.
  launchedFence = 4
  state = await run('manual')
  expect(state.ready('chat', limited, SWITCHED)).toBe(true)
  launchedFence = 3

  // Known signed-out target B: no usable move, not ready before or after original reset.
  settings = {
    ...settings,
    claudeManagedAccounts: accounts.claudeManagedAccounts.map((account) =>
      account.id === 'acct-b' ? { ...account, signedOutAt: ENDED - 5_000 } : account
    )
  }
  state = await run('manual')
  expect(state.ready('chat', limited, SWITCHED + 60_000)).toBe(false)
  expect(state.ready('chat', limited, resetsAt + 60_000)).toBe(false)

  // Cooling-down target B: no usable move, not ready before or after original reset while cooling down.
  settings = {
    ...accounts,
    accountCooldowns: { claude: { 'acct-b': resetsAt + 3_600_000 } }
  }
  state = await run('manual')
  expect(state.ready('chat', limited, SWITCHED + 60_000)).toBe(false)
  expect(state.ready('chat', limited, resetsAt + 60_000)).toBe(false)

  // Fresh cached spent reading on B: no usable move, not ready before or after original reset.
  settings = accounts
  cachedUsage = indexAccountUsageObservations(
    {
      ...reading({ usedPercent: 100, resetsAt: resetsAt + 3_600_000 }),
      provider: 'claude',
      updatedAt: SWITCHED - 1_000,
      usageMetadata: { readingAccount: { accountId: 'acct-b', runtime: 'host', wslDistro: null } }
    },
    []
  )
  state = await run('manual')
  expect(state.ready('chat', limited, SWITCHED + 60_000)).toBe(false)
  expect(state.ready('chat', limited, resetsAt + 60_000)).toBe(false)
  cachedUsage = undefined

  // Open work on the cut's agent: no move.
  openWork = true
  state = await run('manual')
  expect(state.ready('chat', limited, SWITCHED + 60_000)).toBe(false)
  openWork = false

  // Switched back to A: no move.
  currentHome = HIT
  state = await run('manual')
  expect(state.ready('chat', limited, SWITCHED + 60_000)).toBe(false)
})

it('treats switching between two same-home Codex accounts as a usable move via launchAccountId', async () => {
  const resetsAt = SWITCHED + 3_600_000
  const limited = { ...CUT, resetsAt }
  let settings: Record<string, unknown> = {
    activeCodexManagedAccountId: 'codex-b',
    codexManagedAccounts: [
      { id: 'codex-a', email: 'work@example.test', lastAuthenticatedAt: ENDED - 10_000 },
      { id: 'codex-b', email: 'personal@example.test', lastAuthenticatedAt: ENDED - 10_000 }
    ]
  }
  const sources = withSavedAccounts(
    usageLimitAccountSources({
      rateLimits: () => ({
        usageReadingAccount: () => null,
        usageReading: () => null,
        requestUsageReading: () => false,
        cachedAccountUsage: () => new Map()
      }),
      settings: () => settings,
      shellEnvironment: async () => ({}),
      shellEnvironmentRevision: () => 1,
      claudeLaunchEnv: () => ({})
    }),
    () => settings
  )
  const holds = new UsageLimitAccountHolds()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        accountHome: HIT,
        launchedAccount: { fence: 3, accountHome: HIT, accountId: 'codex-a' },
        lease: { runtimeFence: 3 }
      })
    },
    launchAccountHome: async () => HIT,
    usageLimitAutoContinue: {
      accountWitness: sources.accountWitness,
      launchAccountId: sources.launchAccountId,
      usableStartAccount: sources.usableStartAccount
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]

  await holds.attribute('chat', host, limited, SWITCHED)
  let cut = holds.withSwitchReset('chat', limited)
  expect(holds.ready('chat', cut, SWITCHED)).toBe(false)
  expect(holds.verdict('chat', cut, SWITCHED).resetsAt).toBe(resetsAt)

  holds.approveManualWake('chat')
  await holds.attribute('chat', host, limited, SWITCHED)
  cut = holds.withSwitchReset('chat', limited)
  expect(holds.ready('chat', cut, SWITCHED)).toBe(true)
  expect(holds.verdict('chat', cut, SWITCHED).resetsAt).toBe(SWITCHED)

  // Switching back to codex-a on the same home drops the move.
  settings = { ...settings, activeCodexManagedAccountId: 'codex-a' }
  await holds.attribute('chat', host, limited, SWITCHED + 1_000)
  cut = holds.withSwitchReset('chat', limited)
  expect(holds.verdict('chat', cut, SWITCHED + 1_000).resetsAt).toBe(resetsAt)
  expect(holds.ready('chat', cut, SWITCHED + 60_000)).toBe(false)
})
