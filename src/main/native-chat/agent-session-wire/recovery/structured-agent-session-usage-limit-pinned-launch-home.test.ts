import { afterEach, expect, it } from 'vitest'
import type { LegacyAgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { NativeChatUsageLimitCut } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { installClaudeAccountPins } from '../../../claude-accounts/profiles/routing/claude-account-pins'
import { switchTargetHold } from '../../../runtime/agent-session/installation/switch-target-hold'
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

const SPENT_UNTIL = SWITCHED + 3_600_000

/** A bot chat pinned to B, whose spent account lives in another home than the launch that hit the
 *  limit; C's account has no reading source yet. */
function pinnedToSpentB() {
  const state: {
    pin: string
    witness: string
    launch: LegacyAgentSessionAccountHome
    /** Holds the launch-home read open while set. */
    gate?: Promise<void>
  } = { pin: 'bot-b', witness: 'same-selection', launch: HOST }
  installClaudeAccountPins({ bot: (ws) => (ws === 'bot-home' ? state.pin : null) })
  const record = {
    provider: 'claude',
    location: { workspaceId: 'bot-home', wslDistro: null },
    accountHome: BOT,
    launchedAccount: { fence: 3, accountHome: BOT },
    lease: { runtimeFence: 3 }
  }
  const spent = {
    provider: 'claude',
    session: {
      usedPercent: 100,
      resetsAt: SPENT_UNTIL,
      windowMinutes: 300,
      resetDescription: null
    },
    weekly: null,
    updatedAt: SWITCHED + 5_000,
    error: null,
    status: 'ok'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  const host = {
    store: { getRecord: () => record },
    launchAccountHome: async () => {
      await state.gate
      return state.launch
    },
    usageLimitAutoContinue: {
      accountWitness: () => state.witness,
      accountUsage: async () =>
        state.pin === 'bot-c'
          ? undefined
          : {
              scope: HOST.path,
              account: { key: HOST.path, read: () => spent, refresh: () => true }
            }
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  return { state, host, holds: new UsageLimitAccountHolds() }
}

async function heldOnSpentB(chat: ReturnType<typeof pinnedToSpentB>) {
  chat.holds.beginPass(SWITCHED)
  await chat.holds.attribute('bot', chat.host, CUT, SWITCHED)
  const moved = { ...chat.holds.withSwitchReset('bot', CUT), resetsAt: SWITCHED }
  // Pin B's account is spent: the chat is held until its reset.
  expect(chat.holds.verdict('bot', moved, SWITCHED + 20_000).resetsAt).toBe(SPENT_UNTIL)
  return moved
}

async function attributedUnderC(chat: ReturnType<typeof pinnedToSpentB>) {
  chat.state.pin = 'bot-c'
  chat.state.launch = BOT
  chat.holds.beginPass(SWITCHED + 30_000)
  await chat.holds.attribute('bot', chat.host, CUT, SWITCHED + 30_000)
}

it("drops the old pin's quota hold when the next pass attributes under a new pin", async () => {
  const chat = pinnedToSpentB()
  const moved = await heldOnSpentB(chat)
  // Next pass, pinned to C: B's spent account no longer holds the chat.
  await attributedUnderC(chat)
  expect(chat.holds.verdict('bot', moved, SWITCHED + 40_000).resetsAt).toBe(SWITCHED)
})

it("drops the old pin's quota hold after a selection change already dropped its binding", async () => {
  const chat = pinnedToSpentB()
  const moved = await heldOnSpentB(chat)
  // The host selection changes under the same pin: the binding goes, B's hold stays.
  chat.state.witness = 'new-selection'
  expect(chat.holds.bindingHolds('bot', chat.host, chat.holds.attributionBinding('bot'))).toBe(
    false
  )
  // Then the pin moves to C, whose account has no reading: B's reset must not hold C's send.
  await attributedUnderC(chat)
  expect(chat.holds.verdict('bot', moved, SWITCHED + 40_000).resetsAt).toBe(SWITCHED)
})

it("keeps the current pin's quota hold when an attribution under another pin is abandoned", async () => {
  const chat = pinnedToSpentB()
  const moved = await heldOnSpentB(chat)
  // A pass starts under C, and the pin is back on B before that pass's lookup returns.
  let open = (): void => {}
  chat.state.gate = new Promise<void>((done) => {
    open = done
  })
  chat.state.pin = 'bot-c'
  chat.holds.beginPass(SWITCHED + 30_000)
  const abandoned = chat.holds.attribute('bot', chat.host, CUT, SWITCHED + 30_000)
  chat.state.pin = 'bot-b'
  open()
  await abandoned
  // B's spent account still holds the chat: the pass under C never applied.
  expect(chat.holds.verdict('bot', moved, SWITCHED + 40_000).resetsAt).toBe(SPENT_UNTIL)
})

/** When a chat pinned to `bot-b`, on a host that selects `host-acct`, may continue its cut. */
async function continuesAtWhileSpent(spentAccount: string): Promise<number> {
  installClaudeAccountPins({ bot: (ws) => (ws === 'bot-home' ? 'bot-b' : null) })
  const record = {
    provider: 'claude',
    location: { workspaceId: 'bot-home', wslDistro: null },
    accountHome: BOT,
    launchedAccount: { fence: 3, accountHome: BOT },
    lease: { runtimeFence: 3 }
  }
  const settings = {
    claudeManagedAccounts: [],
    accountCooldowns: { claude: { [`v1:m:${spentAccount}:all`]: SPENT_UNTIL } }
  }
  const targetHold = switchTargetHold(
    'claude',
    () => settings,
    () => null,
    () => 'host-acct'
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution and its verdict read only these fields
  const host = {
    store: { getRecord: () => record },
    launchAccountHome: async () => HOST,
    usageLimitAutoContinue: {
      accountWitness: () => 'same-selection',
      launchAccountId: () => 'host-acct',
      automaticSwitchAdapters: new Map([['claude', { targetHold, after: () => 0 }]])
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
  const holds = new UsageLimitAccountHolds()
  await holds.attribute('bot', host, CUT, SWITCHED)
  const moved = { ...holds.withSwitchReset('bot', CUT), resetsAt: SWITCHED }
  return holds.verdict('bot', moved, SWITCHED + 20_000).resetsAt
}

it("holds a pinned chat for its own account's quota, not the host selection's", async () => {
  await expect(continuesAtWhileSpent('host-acct')).resolves.toBe(SWITCHED)
  await expect(continuesAtWhileSpent('bot-b')).resolves.toBe(SPENT_UNTIL)
})
