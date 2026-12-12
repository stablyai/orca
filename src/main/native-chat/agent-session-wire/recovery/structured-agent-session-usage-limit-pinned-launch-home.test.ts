import { afterEach, expect, it } from 'vitest'
import type { LegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { NativeChatUsageLimitCut } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { installClaudeAccountPins } from '../../../claude-accounts/profiles/routing/claude-account-pins'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'

const HOST: LegacyAgentSessionAccountHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/host' }
const BOT: LegacyAgentSessionAccountHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/homes/bot' }
const ENDED = 1_000_000
const SWITCHED = ENDED + 60_000
const CUT: NativeChatUsageLimitCut & { fence: number } = {
  turnItemId: 'turn-1',
  turnEndedAt: ENDED,
  fence: 3
}
// Each chat launched on its own home and still launches there: neither one moved.
const CHATS: Record<string, { workspaceId: string; home: LegacyAgentSessionAccountHome }> = {
  bot: { workspaceId: 'bot-home', home: BOT },
  project: { workspaceId: 'project', home: HOST }
}

afterEach(() => installClaudeAccountPins(undefined))

it("does not lend a pinned chat's launch home to an unpinned chat in the same pass", async () => {
  installClaudeAccountPins({ bot: (ws) => (ws === 'bot-home' ? 'bot-account' : null) })
  const record = (id: string) => ({
    provider: 'claude',
    location: { workspaceId: CHATS[id].workspaceId, wslDistro: null },
    accountHome: CHATS[id].home,
    launchedAccount: { fence: 3, accountHome: CHATS[id].home },
    lease: { runtimeFence: 3 }
  })
  const holds = new UsageLimitAccountHolds()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: { getRecord: record },
    launchAccountHome: async (r: ReturnType<typeof record>) => r.accountHome,
    usageLimitAutoContinue: { accountWitness: () => 'same-selection' }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  holds.beginPass(SWITCHED)
  await holds.attribute('bot', host, CUT, SWITCHED)
  await holds.attribute('project', host, CUT, SWITCHED)
  expect(holds.withSwitchReset('bot', CUT).resetsAt).toBeUndefined()
  expect(holds.withSwitchReset('project', CUT).resetsAt).toBeUndefined()
})

it("drops an attribution and its account move once the chat's pin changes", async () => {
  let pin = 'bot-b'
  installClaudeAccountPins({ bot: (ws) => (ws === 'bot-home' ? pin : null) })
  const record = {
    provider: 'claude',
    location: { workspaceId: 'bot-home', wslDistro: null },
    accountHome: BOT,
    launchedAccount: { fence: 3, accountHome: BOT },
    lease: { runtimeFence: 3 }
  }
  const holds = new UsageLimitAccountHolds()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: { getRecord: () => record },
    // Pin B's account lives in another home than the launch that hit the limit: a move.
    launchAccountHome: async () => HOST,
    usageLimitAutoContinue: { accountWitness: () => 'same-selection' }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  await holds.attribute('bot', host, CUT, SWITCHED)
  expect(holds.withSwitchReset('bot', CUT).resetsAt).toBe(SWITCHED)
  expect(holds.bindingHolds('bot', host, holds.attributionBinding('bot'))).toBe(true)
  // B's reading says nothing about C: the send must not use it.
  pin = 'bot-c'
  expect(holds.bindingHolds('bot', host, holds.attributionBinding('bot'))).toBe(false)
  expect(holds.withSwitchReset('bot', CUT).resetsAt).toBeUndefined()
})

it("drops the old pin's quota hold when the next pass attributes under a new pin", async () => {
  let pin = 'bot-b'
  installClaudeAccountPins({ bot: (ws) => (ws === 'bot-home' ? pin : null) })
  const record = {
    provider: 'claude',
    location: { workspaceId: 'bot-home', wslDistro: null },
    accountHome: BOT,
    launchedAccount: { fence: 3, accountHome: BOT },
    lease: { runtimeFence: 3 }
  }
  const spentUntil = SWITCHED + 3_600_000
  let launch: LegacyAgentSessionAccountHome = HOST
  const holds = new UsageLimitAccountHolds()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: { getRecord: () => record },
    launchAccountHome: async () => launch,
    usageLimitAutoContinue: {
      accountWitness: () => 'same-selection',
      // Pin C's account has no reading source yet.
      accountUsage: async () =>
        pin === 'bot-c'
          ? undefined
          : {
              scope: HOST.path,
              account: {
                key: HOST.path,
                read: () => ({
                  provider: 'claude',
                  session: {
                    usedPercent: 100,
                    resetsAt: spentUntil,
                    windowMinutes: 300,
                    resetDescription: null
                  },
                  weekly: null,
                  updatedAt: SWITCHED + 5_000,
                  error: null,
                  status: 'ok'
                }),
                refresh: () => true
              }
            }
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  holds.beginPass(SWITCHED)
  await holds.attribute('bot', host, CUT, SWITCHED)
  const moved = { ...holds.withSwitchReset('bot', CUT), resetsAt: SWITCHED }
  // Pin B's account is spent: the chat is held until its reset.
  expect(holds.verdict('bot', moved, SWITCHED + 20_000).resetsAt).toBe(spentUntil)

  // Next pass, pinned to C: B's spent account no longer holds the chat.
  pin = 'bot-c'
  launch = BOT
  holds.beginPass(SWITCHED + 30_000)
  await holds.attribute('bot', host, CUT, SWITCHED + 30_000)
  expect(holds.verdict('bot', moved, SWITCHED + 40_000).resetsAt).toBe(SWITCHED)
})
