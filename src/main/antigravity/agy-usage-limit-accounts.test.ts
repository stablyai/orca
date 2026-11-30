import { expect, it, vi } from 'vitest'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { UsageLimitAccountHolds } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { agyUsageLimitAccounts } from './agy-usage-limit-accounts'
import { notifyAntigravityChatAuthChanged } from './antigravity-chat-route'
import { antigravityHostAccountHome } from './antigravity-host-acp'

const HOST_HOME = antigravityHostAccountHome('/home/fixture')
const ENDED = 1_000_000
const RESETS = ENDED + 2 * 60 * 60_000
const SWITCHED = ENDED + 60_000
const CUT = { turnItemId: 'turn-1', resetsAt: RESETS, turnEndedAt: ENDED, fence: 4 }

function makeHost(
  record: {
    provider: AgentSessionRecord['provider']
    location: Pick<AgentSessionRecord['location'], 'wslDistro'>
    accountHome: AgentSessionRecord['accountHome']
    launchedAccount?: AgentSessionRecord['launchedAccount']
    lease: Pick<AgentSessionRecord['lease'], 'runtimeFence'>
  },
  readAuth: () => AntigravityChatAuthConfig
) {
  const { witness, ...accounts } = agyUsageLimitAccounts(readAuth)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  return {
    store: { getRecord: () => record },
    launchAccountHome: async () => null,
    usageLimitAutoContinue: {
      ...accounts,
      accountWitness: witness
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
}

it('releases a subscription quota hold on an existing host-home chat when switching to Gemini API key', async () => {
  let auth: AntigravityChatAuthConfig = { method: 'oauth-personal' }
  const holds = new UsageLimitAccountHolds()
  const host = makeHost(
    {
      provider: 'antigravity',
      location: { wslDistro: null },
      accountHome: HOST_HOME,
      launchedAccount: { fence: 4, accountHome: HOST_HOME, accountId: 'acct-google-1' },
      lease: { runtimeFence: 4 }
    },
    () => auth
  )

  await holds.attribute('chat', host, CUT, SWITCHED)
  expect(holds.ready('chat', CUT, SWITCHED + 20_000)).toBe(false)

  auth = { method: 'gemini-api-key' }
  holds.beginPass(SWITCHED)
  await holds.attribute('chat', host, CUT, SWITCHED)
  const movedCut = holds.withSwitchReset('chat', CUT)
  expect(holds.verdict('chat', movedCut, SWITCHED + 20_000).resetsAt).toBe(SWITCHED)
  expect(holds.ready('chat', movedCut, SWITCHED + 20_000)).toBe(true)

  // Switching back to the exhausted Google account re-holds until its reset.
  auth = { method: 'oauth-personal' }
  holds.beginPass(SWITCHED + 30_000)
  await holds.attribute('chat', host, CUT, SWITCHED + 30_000)
  expect(holds.ready('chat', CUT, SWITCHED + 50_000)).toBe(false)
})

it('releases a pre-fix host-home cut with no recorded launchedAccount when switching to Gemini API key', async () => {
  let auth: AntigravityChatAuthConfig = { method: 'oauth-personal' }
  const holds = new UsageLimitAccountHolds()
  const host = makeHost(
    {
      provider: 'antigravity',
      location: { wslDistro: null },
      accountHome: HOST_HOME,
      lease: { runtimeFence: 4 }
    },
    () => auth
  )

  await holds.attribute('legacy-chat', host, CUT, SWITCHED)
  expect(holds.ready('legacy-chat', CUT, SWITCHED + 20_000)).toBe(false)

  auth = { method: 'gemini-api-key' }
  holds.beginPass(SWITCHED)
  await holds.attribute('legacy-chat', host, CUT, SWITCHED)
  const movedCut = holds.withSwitchReset('legacy-chat', CUT)
  expect(holds.verdict('legacy-chat', movedCut, SWITCHED + 20_000).resetsAt).toBe(SWITCHED)
  expect(holds.ready('legacy-chat', movedCut, SWITCHED + 20_000)).toBe(true)
})

it('notifies usage-limit subscribers immediately when antigravityChatAuth changes', () => {
  const accounts = agyUsageLimitAccounts(() => ({ method: 'gemini-api-key' }))
  const listener = vi.fn()
  const stop = accounts.subscribeAccounts(listener)
  notifyAntigravityChatAuthChanged()
  expect(listener).toHaveBeenCalledTimes(1)
  stop()
  notifyAntigravityChatAuthChanged()
  expect(listener).toHaveBeenCalledTimes(1)
})
