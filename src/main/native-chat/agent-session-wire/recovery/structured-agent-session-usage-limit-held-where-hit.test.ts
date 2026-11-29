// A thread may name a chat's usage limit only while it holds where the chat would run now: the
// sweep's last attribution found the chat on the account its cut hit, and nothing moved since.
import { expect, it } from 'vitest'
import type { LegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { usageLimitOf, type UsageLimitHost } from './structured-agent-session-host-background'
import type { AgentSessionUsageLimitContinue } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire'

const HIT: LegacyAgentSessionAccountHome = { variable: 'CODEX_HOME', path: '/homes/spent' }
const NEXT: LegacyAgentSessionAccountHome = { variable: 'CODEX_HOME', path: '/homes/next' }
const ENDED = 1_000_000
const NOW = ENDED + 60_000
const RESET = NOW + 3_600_000
// A cut whose reset the provider said, still ahead.
const CUT = { turnItemId: 'turn-1', turnEndedAt: ENDED, resetsAt: RESET, fence: 3 }

type Host = Parameters<UsageLimitAccountHolds['attribute']>[1]

const reading = (usedPercent: number): ProviderRateLimits => ({
  provider: 'codex',
  session: { usedPercent, resetsAt: RESET + 3_600_000, windowMinutes: 300, resetDescription: null },
  weekly: null,
  updatedAt: NOW + 5_000,
  error: null,
  status: 'ok'
})

function hostOn(
  options: {
    home?: () => Promise<LegacyAgentSessionAccountHome>
    launchedFence?: number
    accountId?: string
    selectedAccountId?: string
    /** No saved account selected now, or the selection not read yet. */
    deselected?: boolean
    usedPercent?: number
    /** No launch recorded the account the cut ran under. */
    unattributed?: boolean
  } = {}
) {
  const state = { witness: 'w1' }
  const home = options.home ?? (async () => HIT)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: {
      getRecord: () => ({
        provider: 'codex',
        location: { wslDistro: null },
        accountHome: HIT,
        ...(options.unattributed
          ? {}
          : {
              launchedAccount: {
                fence: options.launchedFence ?? 3,
                accountHome: HIT,
                ...(options.accountId ? { accountId: options.accountId } : {})
              }
            }),
        lease: { runtimeFence: 3 }
      })
    },
    launchAccountHome: home,
    usageLimitAutoContinue: {
      accountWitness: () => state.witness,
      launchAccountId: () =>
        options.deselected ? undefined : (options.selectedAccountId ?? options.accountId),
      accountUsage: async (_provider: string, current: LegacyAgentSessionAccountHome) => ({
        scope: current.path,
        account: {
          key: current.path,
          read: () => reading(options.usedPercent ?? 100),
          refresh: () => true
        }
      })
    }
  } as unknown as Host
  return { host, state }
}

const heldWhereHit = (
  holds: UsageLimitAccountHolds,
  host: Host,
  cut: { turnItemId: string; resetsAt: number }
) => holds.hitAccounts.holds('chat', cut, host)

async function heldAfter(host: Host): Promise<{ holds: UsageLimitAccountHolds; held: boolean }> {
  const holds = new UsageLimitAccountHolds()
  await holds.attribute('chat', host, CUT, NOW)
  return { holds, held: heldWhereHit(holds, host, CUT) }
}

it('holds a known reset only once attributed to the account it hit, for that cut', async () => {
  const { host } = hostOn()
  const holds = new UsageLimitAccountHolds()
  // Before the sweep attributes it (a cold cut just read, or a restart), nothing is proved.
  expect(heldWhereHit(holds, host, CUT)).toBe(false)
  await holds.attribute('chat', host, CUT, NOW)
  expect(heldWhereHit(holds, host, CUT)).toBe(true)
  expect(heldWhereHit(holds, host, { ...CUT, turnItemId: 'turn-2' })).toBe(false)
  holds.retain(new Set())
  expect(heldWhereHit(holds, host, CUT)).toBe(false)
})

it('never holds once the chat moved to another home, with room or itself spent', async () => {
  expect((await heldAfter(hostOn({ home: async () => NEXT, usedPercent: 10 }).host)).held).toBe(
    false
  )
  expect((await heldAfter(hostOn({ home: async () => NEXT, usedPercent: 100 }).host)).held).toBe(
    false
  )
})

it('never holds once the chat moved to another saved account in the same home', async () => {
  const moved = hostOn({ accountId: 'a', selectedAccountId: 'b', usedPercent: 10 })
  expect((await heldAfter(moved.host)).held).toBe(false)
  expect((await heldAfter(hostOn({ accountId: 'a' }).host)).held).toBe(true)
})

it('never holds a cut on a saved account once no saved account is selected', async () => {
  // Deselected, or before the selection is read at startup: the launch may not run on that account.
  expect((await heldAfter(hostOn({ accountId: 'a', deselected: true }).host)).held).toBe(false)
})

it('never holds once the chat relaunched since its cut', async () => {
  expect((await heldAfter(hostOn({ launchedFence: 4, usedPercent: 10 }).host)).held).toBe(false)
})

it('holds a cut no launch attributed only while the chat launches under its own home', async () => {
  expect((await heldAfter(hostOn({ unattributed: true }).host)).held).toBe(true)
  const moved = hostOn({ unattributed: true, home: async () => NEXT })
  expect((await heldAfter(moved.host)).held).toBe(false)
  const saved = hostOn({ unattributed: true, selectedAccountId: 'b' })
  expect((await heldAfter(saved.host)).held).toBe(false)
})

it('never holds when the launch home could not be resolved', async () => {
  const failed = hostOn({
    home: async () => {
      throw new Error('no settings')
    }
  })
  expect((await heldAfter(failed.host)).held).toBe(false)
})

it('stops holding the moment the account selection changes, until attributed again', async () => {
  const { host, state } = hostOn()
  const { holds } = await heldAfter(host)
  state.witness = 'w2'
  expect(heldWhereHit(holds, host, CUT)).toBe(false)
  await holds.attribute('chat', host, CUT, NOW)
  expect(heldWhereHit(holds, host, CUT)).toBe(true)
})

function limitHost(options: {
  loaded: boolean
  summary?: { agent: string; usageLimitContinue?: AgentSessionUsageLimitContinue }
  cold?: typeof CUT | null
  held?: boolean
}): UsageLimitHost {
  const published = { turnItemId: CUT.turnItemId, resetsAt: RESET, state: 'off' as const }
  return {
    deps: {
      store: {
        getRecord: () => ({ provider: 'codex' }),
        // The chat is open (listed in the background), so its cut is published.
        isSessionTabVisible: () => false,
        isSessionInBackground: () => true
      }
    },
    hasSession: () => options.loaded,
    readStatusSummary: () => options.summary,
    usageLimitContinue: {
      peekCold: () => (options.cold ? { ...options.cold, chain: 0 } : null),
      readState: () => published,
      heldWhereHit: () => options.held ?? true
    }
  }
}

it("names a loaded chat's limit only while it holds where the chat runs and Orca waits for it", () => {
  const cut = { turnItemId: CUT.turnItemId, resetsAt: RESET, state: 'off' as const }
  const summary = (extra: Partial<AgentSessionUsageLimitContinue> = {}) => ({
    agent: 'codex',
    usageLimitContinue: { ...cut, ...extra }
  })
  expect(usageLimitOf(limitHost({ loaded: true, summary: summary() }), 'chat')).toEqual({
    agent: 'codex',
    resetsAt: RESET
  })
  // Moved, relaunched or the selection changed since the sweep attributed it.
  expect(usageLimitOf(limitHost({ loaded: true, summary: summary(), held: false }), 'chat')).toBe(
    null
  )
  // Orca would continue before the reported reset: room was read, so the limit no longer holds.
  expect(
    usageLimitOf(limitHost({ loaded: true, summary: summary({ continueAt: NOW }) }), 'chat')
  ).toBeNull()
  // Still spent past the reported reset: the reported reset is what the line says.
  expect(
    usageLimitOf(
      limitHost({ loaded: true, summary: summary({ continueAt: RESET + 60_000 }) }),
      'chat'
    )
  ).toEqual({ agent: 'codex', resetsAt: RESET })
})

it("never reads an unloaded chat's retained summary, only the sweep's cut", () => {
  const stale = {
    agent: 'codex',
    usageLimitContinue: { turnItemId: CUT.turnItemId, resetsAt: RESET, state: 'off' as const }
  }
  expect(usageLimitOf(limitHost({ loaded: false, summary: stale }), 'chat')).toBeNull()
  expect(usageLimitOf(limitHost({ loaded: false, summary: stale, cold: CUT }), 'chat')).toEqual({
    agent: 'codex',
    resetsAt: RESET
  })
  expect(
    usageLimitOf(limitHost({ loaded: false, summary: stale, cold: CUT, held: false }), 'chat')
  ).toBeNull()
})
