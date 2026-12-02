import { afterEach, expect, it, vi } from 'vitest'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { UsageLimitAccountHolds } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import {
  onSavedAccountSelected,
  selectedSavedAccount
} from '../providers/accounts/selected-saved-account'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  agyDirectLoginRevision,
  noteAgyDirectLoginChanged,
  resetAgyDirectLoginRevisionForTesting
} from './agy-direct-login-revision'
import {
  ANTIGRAVITY_AUTH_ACCOUNT_IDS,
  agyUsageLimitAccounts,
  antigravityBillingAccountId,
  antigravityBillingAccountLabel
} from './agy-usage-limit-accounts'
import { notifyAntigravityChatAuthChanged } from './antigravity-chat-route'
import { antigravityHostAccountHome } from './antigravity-host-acp'

afterEach(() => {
  resetAgyDirectLoginRevisionForTesting()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
})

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

it('releases a host-home quota hold when agy switches accounts directly with no saved account selected', async () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  const auth: AntigravityChatAuthConfig = { method: 'oauth-personal' }
  const holds = new UsageLimitAccountHolds()
  const host = makeHost(
    {
      provider: 'antigravity',
      location: { wslDistro: null },
      accountHome: HOST_HOME,
      launchedAccount: {
        fence: 4,
        accountHome: HOST_HOME,
        accountId: ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal
      },
      lease: { runtimeFence: 4 }
    },
    () => auth
  )

  await holds.attribute('chat', host, CUT, SWITCHED)
  expect(holds.ready('chat', CUT, SWITCHED + 20_000)).toBe(false)

  noteAgyDirectLoginChanged()
  expect(agyDirectLoginRevision()).toBe(1)
  holds.beginPass(SWITCHED)
  await holds.attribute('chat', host, CUT, SWITCHED)
  const movedCut = holds.withSwitchReset('chat', CUT)
  expect(holds.verdict('chat', movedCut, SWITCHED + 20_000).resetsAt).toBe(SWITCHED)
  expect(holds.ready('chat', movedCut, SWITCHED + 20_000)).toBe(true)

  // A later cut launched on the new direct login stays held until another switch.
  const nextId = antigravityBillingAccountId(auth, '', true)
  expect(nextId).toBe('auth:oauth-personal:login:1')
  expect(antigravityBillingAccountLabel(nextId!)).toBe('Google account')
  const nextHost = makeHost(
    {
      provider: 'antigravity',
      location: { wslDistro: null },
      accountHome: HOST_HOME,
      launchedAccount: { fence: 5, accountHome: HOST_HOME, accountId: nextId },
      lease: { runtimeFence: 5 }
    },
    () => auth
  )
  const nextCut = { ...CUT, turnItemId: 'turn-2', fence: 5 }
  holds.beginPass(SWITCHED + 30_000)
  await holds.attribute('chat-2', nextHost, nextCut, SWITCHED + 30_000)
  expect(holds.ready('chat-2', nextCut, SWITCHED + 50_000)).toBe(false)
})

it('releases a pre-fix host-home cut with no recorded accountId on direct agy login change', async () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  const holds = new UsageLimitAccountHolds()
  const host = makeHost(
    {
      provider: 'antigravity',
      location: { wslDistro: null },
      accountHome: HOST_HOME,
      lease: { runtimeFence: 4 }
    },
    () => ({ method: 'oauth-personal' })
  )

  await holds.attribute('legacy-chat', host, CUT, SWITCHED)
  expect(holds.ready('legacy-chat', CUT, SWITCHED + 20_000)).toBe(false)

  noteAgyDirectLoginChanged()
  holds.beginPass(SWITCHED)
  await holds.attribute('legacy-chat', host, CUT, SWITCHED)
  const movedCut = holds.withSwitchReset('legacy-chat', CUT)
  expect(holds.verdict('legacy-chat', movedCut, SWITCHED + 20_000).resetsAt).toBe(SWITCHED)
  expect(holds.ready('legacy-chat', movedCut, SWITCHED + 20_000)).toBe(true)
})

it('keeps a saved-account hold pinned when a saved account is selected', async () => {
  AGY_HOST_SELECTION.note({
    selectedAccountId: 'acct-google-1',
    accounts: [{ id: 'acct-google-1', email: 'one@example.com' }]
  })
  const holds = new UsageLimitAccountHolds()
  const host = makeHost(
    {
      provider: 'antigravity',
      location: { wslDistro: null },
      accountHome: HOST_HOME,
      launchedAccount: { fence: 4, accountHome: HOST_HOME, accountId: 'acct-google-1' },
      lease: { runtimeFence: 4 }
    },
    () => ({ method: 'oauth-personal' })
  )

  noteAgyDirectLoginChanged()
  await holds.attribute('saved-chat', host, CUT, SWITCHED)
  expect(holds.ready('saved-chat', CUT, SWITCHED + 20_000)).toBe(false)
})

it('watches agy login changes only while Antigravity has an active usage limit and notifies on direct login changes', () => {
  const release = vi.fn()
  const followLoginChanges = vi.fn(() => ({ ready: Promise.resolve(), release }))
  const onDirectLoginChanged = vi.fn()
  const accounts = agyUsageLimitAccounts(() => ({ method: 'oauth-personal' }), {
    onDirectLoginChanged,
    followLoginChanges
  })
  const listener = vi.fn()
  const stop = accounts.subscribeAccounts(listener)

  accounts.setUsageLimitedProviders(new Set(['claude']))
  expect(followLoginChanges).not.toHaveBeenCalled()

  accounts.setUsageLimitedProviders(new Set(['antigravity']))
  accounts.setUsageLimitedProviders(new Set(['antigravity', 'codex']))
  expect(followLoginChanges).toHaveBeenCalledTimes(1)
  expect(release).not.toHaveBeenCalled()

  noteAgyDirectLoginChanged()
  expect(onDirectLoginChanged).toHaveBeenCalledTimes(1)
  expect(listener).toHaveBeenCalledTimes(1)

  accounts.setUsageLimitedProviders(new Set())
  expect(release).toHaveBeenCalledTimes(1)

  // Unsubscribing releases any active login watcher cleanly.
  accounts.setUsageLimitedProviders(new Set(['antigravity']))
  expect(followLoginChanges).toHaveBeenCalledTimes(2)
  stop()
  expect(release).toHaveBeenCalledTimes(2)
})

it('reports direct agy login changes to saved-account readers when no saved account is selected', () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  const listener = vi.fn()
  const stop = onSavedAccountSelected(listener)
  expect(selectedSavedAccount('antigravity')).toBeUndefined()

  noteAgyDirectLoginChanged()
  expect(listener).toHaveBeenCalledTimes(1)
  expect(selectedSavedAccount('antigravity')).toBe('auth:oauth-personal:login:1')

  stop()
})
