import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { LegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS,
  type NativeChatUsageLimitCut,
  usageLimitStopWithdrawal
} from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { agentSessionRecordFixture } from '../../testing/agent-session-record-test-fixture'
import { cancelsCut } from './structured-agent-session-usage-limit-disposition'
import { isOptionalUsageLimitContinueCancel } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue'

import {
  HIT,
  NEXT,
  ENDED,
  SWITCHED,
  CUT,
  reading
} from './structured-agent-session-usage-limit-account-hold.test-fixture'

function attributed(current: LegacyAgentSessionAccountHome, reading: ProviderRateLimits | null) {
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

it('continues an unknown-reset cut once the chat moved to an account with room', async () => {
  const holds = await attributed(NEXT, reading({ usedPercent: 10, resetsAt: SWITCHED + 3_600_000 }))
  const cut = holds.withSwitchReset('chat', CUT)
  expect(cut.resetsAt).toBe(SWITCHED)
  expect(holds.schedulable('chat', cut, SWITCHED + 20_000)).toBe(true)
  expect(holds.ready('chat', { ...cut, resetsAt: SWITCHED }, SWITCHED + 20_000)).toBe(true)
})

it('releases a resetless unnamed agy root after relaunch on same-home or cross-home moves without recording ? resets', async () => {
  const hostHome = { variable: 'GEMINI_HOME', path: '/homes/agy' }
  const orcaHome = { variable: 'GEMINI_HOME', path: '/homes/agy-orca' }
  const root = {
    ...CUT,
    chain: 0,
    launchAccount: {
      fence: CUT.fence,
      accountHome: hostHome,
      accountId: '?',
      route: 'managed' as const
    }
  }
  const record = agentSessionRecordFixture({
    sessionId: 'chat',
    provider: 'antigravity',
    accountHome: hostHome,
    launchedAccount: { fence: 4, accountHome: hostHome, accountId: 'b', route: 'managed' }
  })
  let selected: string | undefined
  let launchHome = hostHome
  const host = {
    store: { getRecord: () => record },
    launchAccountHome: async () => launchHome,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      subscribe: () => () => {},
      isWorkspaceAsleep: () => false,
      launchAccountId: () => selected
    }
  }
  const holds = new UsageLimitAccountHolds()
  await holds.attribute('chat', host, root, ENDED)
  expect(holds.movedAndDue('chat', root, ENDED)).toBe(false)

  // Verified same-home move releases after relaunch.
  selected = 'b'
  holds.beginPass(SWITCHED)
  await holds.attribute('chat', host, root, SWITCHED)
  const sameHomeCut = holds.withSwitchReset('chat', root)
  expect(sameHomeCut.resetsAt).toBe(SWITCHED)
  expect(
    holds.schedulable('chat', sameHomeCut, SWITCHED + 20_000) &&
      holds.ready('chat', sameHomeCut, SWITCHED + 20_000)
  ).toBe(true)

  // Cross-home switch (e.g. failed first turn moving to Gemini API key home) also releases.
  selected = 'auth:gemini-api-key'
  launchHome = orcaHome
  holds.beginPass(SWITCHED + 30_000)
  await holds.attribute('chat', host, root, SWITCHED + 30_000)
  const crossHomeCut = holds.withSwitchReset('chat', root)
  expect(crossHomeCut.resetsAt).toBe(SWITCHED + 30_000)
  expect(
    holds.schedulable('chat', crossHomeCut, SWITCHED + 50_000) &&
      holds.ready('chat', crossHomeCut, SWITCHED + 50_000)
  ).toBe(true)

  // Known-reset quota cuts on '?' (root or signed-out onward) never record an in-memory reset for '?'.
  const futureReset = SWITCHED + 3_600_000
  const unnamedRecord = agentSessionRecordFixture({
    sessionId: 'unnamed',
    provider: 'antigravity',
    accountHome: hostHome,
    launchedAccount: { fence: 4, accountHome: hostHome, accountId: '?', route: 'managed' }
  })
  const namedRecord = agentSessionRecordFixture({
    sessionId: 'named',
    provider: 'antigravity',
    accountHome: hostHome,
    launchedAccount: { fence: 4, accountHome: hostHome, accountId: 'a', route: 'managed' }
  })
  const quotaHost = {
    store: { getRecord: (id: string) => (id === 'unnamed' ? unnamedRecord : namedRecord) },
    launchAccountHome: async () => hostHome,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      subscribe: () => () => {},
      isWorkspaceAsleep: () => false,
      launchAccountId: () => '?'
    }
  }
  const timedCut = { ...CUT, fence: 4, resetsAt: futureReset }
  holds.beginPass(SWITCHED)
  await holds.attribute('unnamed', quotaHost, timedCut, SWITCHED)
  await holds.attribute(
    'unnamed',
    quotaHost,
    {
      ...CUT,
      turnItemId: 'turn-2',
      fence: 3,
      signedOut: { at: ENDED + 1_000, fence: 4, cause: 'quota', resetsAt: futureReset }
    },
    SWITCHED
  )
  await holds.attribute('named', quotaHost, timedCut, SWITCHED)
  expect(holds.verdict('named', timedCut, SWITCHED + 1).resetsAt).toBe(SWITCHED)
})

it('holds it while the account it moved to is spent too', async () => {
  const spentUntil = SWITCHED + 3_600_000
  const holds = await attributed(NEXT, reading({ usedPercent: 100, resetsAt: spentUntil }))
  const cut = { ...holds.withSwitchReset('chat', CUT), resetsAt: SWITCHED }
  expect(holds.ready('chat', cut, SWITCHED + 20_000)).toBe(false)
  expect(holds.verdict('chat', cut, SWITCHED + 20_000).resetsAt).toBe(spentUntil)
})

it('keeps stale known spending on a moved account past the reading wait', async () => {
  const holds = new UsageLimitAccountHolds()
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

it('does not release a moved chat from room that predates its turn', async () => {
  const room = {
    ...reading({ usedPercent: 0, resetsAt: SWITCHED + 3_600_000 }),
    updatedAt: ENDED - 1
  }
  const holds = await attributed(NEXT, room)
  const cut = { ...holds.withSwitchReset('chat', CUT), resetsAt: SWITCHED }
  expect(holds.verdict('chat', cut, SWITCHED).resetsAt).toBe(SWITCHED)
  expect(holds.ready('chat', cut, SWITCHED)).toBe(false)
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

it('releases a same-account cut early only when the window that stopped it clearly recovered', async () => {
  const resetsAt = SWITCHED + 4 * 24 * 60 * 60 * 1000
  const recoveredAt = SWITCHED + 120_000
  const now = recoveredAt + 30_000
  const sameAccount = async (
    current: ProviderRateLimits,
    turnEndedAt: number | undefined,
    window: NativeChatUsageLimitCut['window'] = 'weekly'
  ) => {
    const holds = new UsageLimitAccountHolds()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
    const host = {
      store: {
        getRecord: () => ({
          provider: 'codex',
          location: { wslDistro: null },
          launchedAccount: { fence: 3, accountHome: HIT, route: 'system' },
          lease: { runtimeFence: 3 }
        })
      },
      launchAccountHome: async () => HIT,
      usageLimitAutoContinue: {
        accountUsage: async () => ({
          scope: HIT.path,
          account: { key: HIT.path, read: () => current, refresh: () => false }
        })
      }
    } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
    const cut = { turnItemId: 'turn-1', turnEndedAt, fence: 3, resetsAt, window }
    await holds.attribute('chat', host, cut, now)
    return { holds, cut }
  }
  const recovered: ProviderRateLimits = {
    provider: 'codex',
    session: {
      usedPercent: 0,
      windowMinutes: 300,
      resetsAt: now + 3_600_000,
      resetDescription: null
    },
    weekly: { usedPercent: 10, windowMinutes: 10_080, resetsAt, resetDescription: null },
    updatedAt: recoveredAt,
    error: null,
    status: 'ok'
  }
  const lifted = await sameAccount(recovered, ENDED)
  expect(lifted.holds.verdict('chat', lifted.cut, now).resetsAt).toBe(recoveredAt)
  expect(lifted.holds.ready('chat', lifted.cut, now)).toBe(true)

  const weekly = (usedPercent: number) => ({
    ...recovered,
    weekly: { usedPercent, windowMinutes: 10_080, resetsAt, resetDescription: null }
  })
  for (const blocked of [
    weekly(98),
    weekly(99),
    weekly(100),
    { ...recovered, updatedAt: ENDED },
    { ...recovered, updatedAt: ENDED - 1 },
    { ...recovered, usageMetadata: { source: 'live-session' as const } },
    { ...recovered, status: 'error' as const, error: 'offline' }
  ]) {
    const kept = await sameAccount(blocked, ENDED)
    expect(kept.holds.verdict('chat', kept.cut, now).resetsAt).toBe(resetsAt)
    expect(kept.holds.ready('chat', kept.cut, now)).toBe(false)
  }

  // One model's own limit leaves the account windows with room.
  const modelLimited = await sameAccount(recovered, ENDED, 'weeklyModel')
  expect(modelLimited.holds.verdict('chat', modelLimited.cut, now).resetsAt).toBe(resetsAt)
  expect(modelLimited.holds.ready('chat', modelLimited.cut, now)).toBe(false)

  const missingTurnEnd = await sameAccount(recovered, undefined)
  expect(missingTurnEnd.holds.verdict('chat', missingTurnEnd.cut, now).resetsAt).toBe(resetsAt)
  expect(missingTurnEnd.holds.ready('chat', missingTurnEnd.cut, now)).toBe(false)
})
