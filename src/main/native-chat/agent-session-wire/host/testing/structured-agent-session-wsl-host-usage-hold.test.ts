import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { fetchActiveClaudeRateLimits } from '../../../../rate-limits/providers/claude/claude-active-usage-fetch'
import { partialRuntimeStore } from '../../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

vi.mock('../../../../rate-limits/providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))

const RESET = NOW + 60_000
const WEEKLY_RESET = NOW + 3_600_000
const HOME = '/made-up/claude-profiles/account-a/home'

let rig: QueuedMessageTestRig | undefined
// An API key in the developer's own shell would make the account one without usage limits.
beforeEach(() => CLAUDE_NON_SUBSCRIPTION_ENV.forEach((name) => vi.stubEnv(name, undefined)))
afterEach(async () => {
  vi.unstubAllEnvs()
  await rig?.dispose()
})

function weekly(usedPercent: number, updatedAt: number, resetsAt: number): ProviderRateLimits {
  return {
    provider: 'claude',
    session: null,
    weekly: { usedPercent, windowMinutes: 10_080, resetsAt, resetDescription: null },
    updatedAt,
    error: null,
    status: 'ok'
  }
}

async function limitedChatOnWslHost(readsClaudeUsage?: boolean) {
  let clock = NOW
  const store = partialRuntimeStore()
  // One settings object until a write, as the real store returns: its identity is its version.
  const settings = store.getSettings()
  const runtime = new OrcaRuntimeService({ ...store, getSettings: () => settings })
  runtime.setHostAccountLaunchEnv({
    wslDistro: 'Ubuntu',
    claude: { CLAUDE_CONFIG_DIR: HOME },
    terminal: {}
  })
  if (readsClaudeUsage !== undefined) {
    runtime.setHostClaudeUsageReads(readsClaudeUsage)
  }
  const accountHome = () => ({ variable: 'CLAUDE_CONFIG_DIR' as const, path: HOME })
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    now: () => clock,
    restartable: true,
    acquiredAccountHome: accountHome,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...runtime.getAutomaticSwitchRuntime().accountSources
    }
  })
  rig = current
  const { host } = current
  host.deps.launchAccountHome = async () => accountHome()
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await current.store.setSessionTabVisibility(SESSION, true)
  const { journal } = await current.host.conversation(SESSION)
  await appendUsageLimitedTurn(journal, {
    fence: current.store.getRecord(SESSION)!.lease.runtimeFence,
    resetsAt: RESET
  })
  // At rest, as a chat that waits hours for a reset is: no agent holds a lease over the clock jumps.
  await host.serialize(SESSION, () =>
    host.collaboratorsForTests().lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  return async (at: number) => {
    clock = at
    await current.host.usageLimitContinue.tick()
    return (await journal.reads.pendingSubmissions()).filter(({ origin }) => origin === 'host')
  }
}

it('holds a WSL host chat past its reset while the account it runs on is still out of quota', async () => {
  const pass = await limitedChatOnWslHost(true)
  vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValue(
    weekly(100, RESET + 20_000, WEEKLY_RESET)
  )
  await pass(NOW + 1_000)
  expect(await pass(RESET + 20_000)).toEqual([])
  expect(await pass(RESET + 300_000)).toEqual([])
  // The chat's bar shows this time instead of saying that Claude is back.
  expect(await rig?.host.readUsageLimitContinue(SESSION)).toMatchObject({
    state: 'scheduled',
    continueAt: WEEKLY_RESET
  })

  vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValue(
    weekly(0, WEEKLY_RESET + 20_000, WEEKLY_RESET + 604_800_000)
  )
  await pass(WEEKLY_RESET + 20_000)
  await eventually(async () => expect(await pass(WEEKLY_RESET + 40_000)).toHaveLength(1))
})

it('holds a WSL host chat it first looks at long after the reset, once usage says it is still out', async () => {
  const pass = await limitedChatOnWslHost(true)
  vi.mocked(fetchActiveClaudeRateLimits).mockResolvedValue(
    weekly(100, RESET + 600_000, WEEKLY_RESET)
  )
  expect(await pass(RESET + 600_000)).toEqual([])
  expect(await pass(RESET + 900_000)).toEqual([])
})

it('continues a WSL host chat first looked at long after the reset when usage cannot be read', async () => {
  const pass = await limitedChatOnWslHost(true)
  vi.mocked(fetchActiveClaudeRateLimits).mockRejectedValue(new Error('offline'))
  expect(await pass(RESET + 600_000)).toEqual([])
  await eventually(async () => expect(await pass(RESET + 900_000)).toHaveLength(1))
})

it.each([
  ['its desktop turned that off', false],
  ['its desktop has not sent that setting yet', undefined]
])('never reads Claude usage from a WSL host when %s', async (_case, readsClaudeUsage) => {
  vi.mocked(fetchActiveClaudeRateLimits).mockClear()
  const pass = await limitedChatOnWslHost(readsClaudeUsage)
  await pass(NOW + 1_000)
  await pass(RESET + 20_000)
  await eventually(async () => expect(await pass(RESET + 200_000)).toHaveLength(1))
  expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
})
