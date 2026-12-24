import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import {
  HIT,
  NEXT,
  ENDED,
  SWITCHED,
  CUT,
  reading
} from './structured-agent-session-usage-limit-account-hold.test-fixture'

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

it('keeps a moved cut schedulable when the only room reading is older than a day', async () => {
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
  expect(refreshes).toBe(1)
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
