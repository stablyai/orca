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
  agyDirectLoginBootId,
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
  AGY_HOST_SELECTION.note({
    selectedAccountId: 'acct-google-1',
    accounts: [{ id: 'acct-google-1', email: 'one@example.com' }]
  })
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
  holds.approveManualWake('chat')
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
  holds.approveManualWake('legacy-chat')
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
  holds.approveManualWake('chat')
  await holds.attribute('chat', host, CUT, SWITCHED)
  const movedCut = holds.withSwitchReset('chat', CUT)
  expect(holds.verdict('chat', movedCut, SWITCHED + 20_000).resetsAt).toBe(SWITCHED)
  expect(holds.ready('chat', movedCut, SWITCHED + 20_000)).toBe(true)

  // A later cut launched on the new direct login stays held until another switch.
  const nextId = antigravityBillingAccountId(auth, '', true)
  expect(nextId).toBe(`auth:oauth-personal:boot:${agyDirectLoginBootId()}:1`)
  expect(antigravityBillingAccountLabel(nextId!)).toEqual({
    label: 'Google account',
    method: 'oauth-personal'
  })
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

it('preserves a persisted direct-login hold across an Orca restart and releases it without collision on the next switch', async () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  resetAgyDirectLoginRevisionForTesting('boot-1')
  const auth: AntigravityChatAuthConfig = { method: 'oauth-personal' }

  // Before restart: launch after one switch and persist the boot-1 accountId on the record.
  noteAgyDirectLoginChanged()
  const persistedId = antigravityBillingAccountId(auth, '', true)
  expect(persistedId).toBe('auth:oauth-personal:boot:boot-1:1')

  // Simulate Orca restart with a fresh boot nonce and revision reset to 0.
  resetAgyDirectLoginRevisionForTesting('boot-2')
  const holds = new UsageLimitAccountHolds()
  const host = makeHost(
    {
      provider: 'antigravity',
      location: { wslDistro: null },
      accountHome: HOST_HOME,
      launchedAccount: { fence: 4, accountHome: HOST_HOME, accountId: persistedId },
      lease: { runtimeFence: 4 }
    },
    () => auth
  )

  // No switch has happened since restart: hold MUST stay held.
  await holds.attribute('restarted-chat', host, CUT, SWITCHED)
  expect(holds.ready('restarted-chat', CUT, SWITCHED + 20_000)).toBe(false)

  // First switch after restart produces boot-2:1 (never colliding with boot-1:1) and releases.
  noteAgyDirectLoginChanged()
  expect(antigravityBillingAccountId(auth, '', true)).toBe('auth:oauth-personal:boot:boot-2:1')
  holds.beginPass(SWITCHED)
  holds.approveManualWake('restarted-chat')
  await holds.attribute('restarted-chat', host, CUT, SWITCHED)
  const movedCut = holds.withSwitchReset('restarted-chat', CUT)
  expect(holds.verdict('restarted-chat', movedCut, SWITCHED + 20_000).resetsAt).toBe(SWITCHED)
  expect(holds.ready('restarted-chat', movedCut, SWITCHED + 20_000)).toBe(true)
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
  holds.approveManualWake('legacy-chat')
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

it('watches agy login changes only while Antigravity is blocked on agy direct login and avoids duplicate idle restarts', () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  let auth: AntigravityChatAuthConfig = { method: 'oauth-personal' }
  const release = vi.fn()
  const followLoginChanges = vi.fn(() => ({ ready: Promise.resolve(), release }))
  const onDirectLoginChanged = vi.fn()
  const accounts = agyUsageLimitAccounts(() => auth, {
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

  // External direct login change triggers both idle restart and sweep notification.
  noteAgyDirectLoginChanged()
  expect(onDirectLoginChanged).toHaveBeenCalledTimes(1)
  expect(listener).toHaveBeenCalledTimes(1)

  // In-app sign-in with skipIdleRestart notifies sweep without restarting idle chats twice.
  noteAgyDirectLoginChanged({ skipIdleRestart: true })
  expect(onDirectLoginChanged).toHaveBeenCalledTimes(1)
  expect(listener).toHaveBeenCalledTimes(2)

  // Switching to Gemini API key tears down the direct-login watcher while the cut is still open.
  auth = { method: 'gemini-api-key' }
  notifyAntigravityChatAuthChanged()
  expect(release).toHaveBeenCalledTimes(1)

  // Switching back to Google re-attaches; selecting an Orca saved account tears it down again.
  auth = { method: 'oauth-personal' }
  notifyAntigravityChatAuthChanged()
  expect(followLoginChanges).toHaveBeenCalledTimes(2)
  AGY_HOST_SELECTION.note({
    selectedAccountId: 'acct-1',
    accounts: [{ id: 'acct-1', email: 'one@example.com' }]
  })
  expect(release).toHaveBeenCalledTimes(2)

  // Clearing saved selection re-attaches; unsubscribing releases cleanly.
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  expect(followLoginChanges).toHaveBeenCalledTimes(3)
  stop()
  expect(release).toHaveBeenCalledTimes(3)
})

it('reports direct agy login changes to saved-account readers when no saved account is selected', () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  const listener = vi.fn()
  const stop = onSavedAccountSelected(listener)
  expect(selectedSavedAccount('antigravity')).toBeUndefined()

  noteAgyDirectLoginChanged()
  expect(listener).toHaveBeenCalledTimes(1)
  expect(selectedSavedAccount('antigravity')).toBe(
    `auth:oauth-personal:boot:${agyDirectLoginBootId()}:1`
  )

  stop()
})

it('gives a sign-in method only to an account with no name of its own', () => {
  AGY_HOST_SELECTION.note({
    selectedAccountId: null,
    accounts: [
      { id: 'named', email: 'one@example.com', displayName: 'Work' },
      { id: 'emailed', email: 'two@example.com' }
    ]
  })
  expect(
    [
      'auth:gemini-api-key',
      'auth:agent-platform',
      'auth:oauth-personal',
      'auth:oauth-business',
      'auth:oauth-business:boot:boot-1:2',
      'auth:oauth-business:unknown',
      'auth:oauth-business:named',
      'named',
      'emailed',
      'unknown'
    ].map((id) => antigravityBillingAccountLabel(id))
  ).toEqual([
    { label: 'Gemini API key', method: 'gemini-api-key' },
    { label: 'Google Agent Platform', method: 'agent-platform' },
    { label: 'Google account', method: 'oauth-personal' },
    { label: 'Gemini Enterprise', method: 'oauth-business' },
    { label: 'Gemini Enterprise', method: 'oauth-business' },
    { label: 'Gemini Enterprise', method: 'oauth-business' },
    { label: 'Work (one@example.com)' },
    { label: 'Work (one@example.com)' },
    { label: 'two@example.com' },
    undefined
  ])
})
