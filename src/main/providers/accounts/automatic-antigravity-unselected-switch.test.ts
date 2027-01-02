// @orca-isolated-worker -- Isolates fake app paths and AGY_HOST_SELECTION.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { ANTIGRAVITY_AUTH_ACCOUNT_IDS } from '../../antigravity/accounts/agy-usage-limit-accounts'
import { AntigravityAccountService } from '../../antigravity/accounts/native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault
} from '../../antigravity/accounts/native-account-store'
import { credential } from '../../antigravity/accounts/native-account-test-fixtures'
import { parseAntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import {
  noteAgyDirectLoginChanged,
  resetAgyDirectLoginRevisionForTesting
} from '../../antigravity/login/agy-direct-login-revision'
import { UNNAMED_LOGIN } from '../../antigravity/login/agy-login-key'
import { HOST_TEST_NOW as NOW } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { switchAntigravityAfterLimit } from './automatic-antigravity-account-switch'
import {
  DESTINATION,
  RESET,
  SOURCE,
  THIRD,
  storedAccount
} from './automatic-antigravity-account-switch.test-fixture'
import {
  AGY_MODEL,
  createAgyHarness,
  root
} from './automatic-antigravity-account-switch.test-support'
import type { AutomaticAccountSwitchCut, AutomaticSwitchStop } from './automatic-switch-adapter'

async function makeUnselectedCut(
  h: Awaited<ReturnType<typeof createAgyHarness>>,
  id: string,
  accountId: string = ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal
): Promise<AutomaticAccountSwitchCut> {
  const cut = await h.makeCut(id, accountId, AGY_MODEL)
  return {
    ...cut,
    record: {
      ...cut.record,
      launchedAccount: {
        accountHome: cut.home,
        accountId,
        fence: cut.cut.fence,
        route: 'unknown'
      }
    },
    sourceProof: { kind: 'unknown' }
  }
}

function tokenPath() {
  return join(root, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
}

async function runWithCustomService(
  service: AntigravityAccountService,
  cut: AutomaticAccountSwitchCut,
  paused: string[] = []
) {
  let settings = getDefaultSettings(root)
  settings.automaticAccountSwitching = true
  if (paused.length) {
    settings.pausedAccounts = { antigravity: paused }
  }
  const stops: AutomaticSwitchStop[] = []
  const result = await switchAntigravityAfterLimit(
    {
      provider: 'antigravity',
      stop: (reason) => {
        stops.push(reason)
      },
      hostId: cut.record?.location.executionHostId ?? 'local',
      cuts: [cut],
      isCurrent: () => true,
      commitAtCut: async (_, run) => run()
    },
    {
      runtime: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime only reads getSettings.
        requireStore: () => ({ getSettings: () => settings }) as never,
        getUsageRateLimits: () => null,
        onAntigravityAccountSwitched: async () => ({})
      },
      settings: () => settings,
      saveState: (patch) => {
        settings = { ...settings, ...patch }
      },
      flushState: async () => {},
      launchEnvironment: async () => ({ HOME: root }),
      now: () => NOW,
      service
    }
  )
  return { result, stops }
}

it('switches 4 concurrent unselected chats past paused B to C, skips cooldown fabrication, and caps onward hops', async () => {
  const h = await createAgyHarness()
  h.vault().selectedAccountId = null
  h.setPaused(['b'])
  const cuts = await Promise.all(['c1', 'c2', 'c3', 'c4'].map((id) => makeUnselectedCut(h, id)))

  const first = await h.runSwitch(cuts)
  expect(first).toMatchObject({ movedTo: 'c@example.invalid' })
  const handledIds = first && !('reasons' in first) ? first.handled?.map((c) => c.id) : []
  expect(handledIds).toEqual(['c1', 'c2', 'c3', 'c4'])
  expect(h.vault().selectedAccountId).toBe('c')
  expect(await h.tokenContents()).toBe(THIRD)
  expect(h.settings().accountCooldowns?.antigravity).toEqual({})
  expect(h.settings().accountFallbackCooldowns?.antigravity).toEqual({})

  const onwardCut: AutomaticAccountSwitchCut = {
    ...cuts[0],
    launchedAccountId: 'c',
    sourceProof: { kind: 'managed', accountId: 'c' },
    onward: { accountId: 'c', signedOutAt: NOW + 1_000, cause: 'quota', resetsAt: RESET }
  }
  const second = await h.runSwitch([onwardCut], NOW + 2_000)
  expect(second).toMatchObject({
    reasons: [expect.objectContaining({ reason: 'no-other-account', onwardCause: 'quota' })]
  })
  expect(h.vault().selectedAccountId).toBe('c')
  expect(await h.tokenContents()).toBe(THIRD)
})

it('reconciles a post-write crash without reversing B back to A on an unselected cut', async () => {
  const h = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)]
  })
  h.vault().selectedAccountId = null
  h.vault().pendingAutomaticSelection = 'b'
  await writeFile(tokenPath(), DESTINATION, { mode: 0o600 })
  const cut = await makeUnselectedCut(h, 'post-write-crash')

  const result = await h.runSwitch([cut])
  expect(result).toBeUndefined()
  expect(h.stops).toEqual(['person_or_newer_work'])
  expect(h.vault().selectedAccountId).toBe('b')
  expect(h.vault().pendingAutomaticSelection).toBeUndefined()
  expect(await h.tokenContents()).toBe(DESTINATION)
})

it('stops quietly with source_unknown and zero probes when vault has 0 accounts on a locked keychain', async () => {
  const h = await createAgyHarness({ accounts: [] })
  const cut = await makeUnselectedCut(h, 'empty-vault')
  const vault: AntigravityAccountVault = { selectedAccountId: null, accounts: [] }
  const store: AntigravityAccountStore = {
    read: vi.fn(async () => structuredClone(vault)),
    write: vi.fn(async () => {})
  }
  const automaticSelection = vi.fn(async () => false)
  const readWithoutPrompt = vi.fn(async () => ({ credential: null }))
  const read = vi.fn(async () => null)
  const service = new AntigravityAccountService(
    store,
    { automaticSelection, readWithoutPrompt, read, write: vi.fn(async () => {}) },
    () => NOW,
    undefined,
    () => true
  )

  const { result, stops } = await runWithCustomService(service, cut)
  expect(result).toBeUndefined()
  expect(stops).toEqual(['source_unknown'])
  expect(automaticSelection).not.toHaveBeenCalled()
  expect(readWithoutPrompt).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
})

it('rejects unselected cuts with spentHost when an explicit selection exists before or during the switch', async () => {
  let reads = 0
  const h = await createAgyHarness({
    onVaultRead: async () => {
      reads += 1
      if (reads === 3) {
        h.vault().selectedAccountId = 'b'
        await writeFile(tokenPath(), DESTINATION, { mode: 0o600 })
      }
    }
  })
  h.vault().selectedAccountId = null
  const cut: AutomaticAccountSwitchCut = {
    ...(await makeUnselectedCut(h, 'spent-host-bypass')),
    spentHost: () => true
  }

  const result = await h.runSwitch([cut])
  expect(result).toBeUndefined()
  expect(h.vault().selectedAccountId).toBe('b')
  expect(await h.tokenContents()).toBe(DESTINATION)
})

it.each([
  [
    'all backups paused',
    [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
    ['b'],
    'all-paused'
  ],
  ['single saved account', [storedAccount('a', SOURCE)], [], 'no-other-account']
] as const)(
  'reports visible skip reason when %s and selectedAccountId is null',
  async (_, accounts, paused, reason) => {
    const h = await createAgyHarness({ accounts: [...accounts] })
    h.vault().selectedAccountId = null
    if (paused.length) {
      h.setPaused([...paused])
    }
    const cut = await makeUnselectedCut(h, `skip-${reason}`)

    const result = await h.runSwitch([cut])
    expect(result).toMatchObject({ reasons: [expect.objectContaining({ reason })] })
    expect(h.vault().selectedAccountId).toBeNull()
    expect(await h.tokenContents()).toBe(SOURCE)
  }
)

const PERSONAL_FAIL_CLOSED_MODES = new Set(['explicit', 'unmatched', 'ambiguous', 'stale-direct'])

it.each([
  ['explicit selection already set', 'explicit'],
  ['unmatched native login', 'unmatched'],
  ['ambiguous saved accounts', 'ambiguous'],
  ['oauth-business cut', ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness],
  ['gemini-api-key cut', ANTIGRAVITY_AUTH_ACCOUNT_IDS.geminiApiKey],
  ['agent-platform cut', ANTIGRAVITY_AUTH_ACCOUNT_IDS.agentPlatform],
  ['unnamed login cut', UNNAMED_LOGIN],
  ['stale direct-login revision', 'stale-direct']
] as const)('fails closed with zero native writes for %s', async (_, mode) => {
  resetAgyDirectLoginRevisionForTesting('boot-test')
  try {
    const h = await createAgyHarness()
    h.vault().selectedAccountId = mode === 'explicit' ? 'b' : null
    if (mode === 'explicit') {
      await writeFile(tokenPath(), DESTINATION, { mode: 0o600 })
    } else if (mode === 'unmatched') {
      await writeFile(tokenPath(), credential('z', 9), { mode: 0o600 })
    } else if (mode === 'ambiguous') {
      h.vault().accounts.push({ ...storedAccount('a', SOURCE), id: 'a-dup' })
    }
    const expectedToken = await h.tokenContents()
    const cutAccountId = PERSONAL_FAIL_CLOSED_MODES.has(mode)
      ? ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal
      : mode
    const cut = await makeUnselectedCut(h, `fail-closed-${mode}`, cutAccountId)
    if (mode === 'stale-direct') {
      noteAgyDirectLoginChanged()
    }

    const result = await h.runSwitch([cut])
    expect(result).toBeUndefined()
    expect(h.stops).toEqual(['source_unknown'])
    expect(await h.tokenContents()).toBe(expectedToken)
  } finally {
    resetAgyDirectLoginRevisionForTesting()
  }
})

it('resolves a macOS in-place refreshed keychain login prompt-free and fails closed when unread', async () => {
  const h = await createAgyHarness()
  const cut = await makeUnselectedCut(h, 'macos-keychain')
  const makeKeychainService = (withVerified: boolean) => {
    const vault: AntigravityAccountVault = {
      selectedAccountId: null,
      accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
      ...(withVerified
        ? {
            verifiedLogin: {
              fingerprint: 'fp-before-refresh',
              createdAt: '20270101000000Z',
              email: 'a@example.invalid',
              subject: 'a',
              authMethod: 'consumer',
              accountId: 'a',
              expiryRead: true
            }
          }
        : {})
    }
    const read = vi.fn(async () => parseAntigravityNativeCredential(SOURCE))
    const service = new AntigravityAccountService(
      { read: async () => structuredClone(vault), write: async () => {} },
      {
        automaticSelection: async () => true,
        readWithoutPrompt: async () => ({
          fingerprint: 'fp-after-refresh',
          createdAt: '20270101000000Z',
          stableFrom: NOW - 2_000,
          settled: true
        }),
        read,
        write: vi.fn(async () => {})
      },
      () => NOW,
      undefined,
      () => true
    )
    return { service, read }
  }

  const refreshed = makeKeychainService(true)
  const resRefreshed = await runWithCustomService(refreshed.service, cut, ['b'])
  expect(resRefreshed.result).toMatchObject({
    reasons: [expect.objectContaining({ reason: 'all-paused' })]
  })
  expect(refreshed.read).not.toHaveBeenCalled()

  const unread = makeKeychainService(false)
  const resUnread = await runWithCustomService(unread.service, cut, ['b'])
  expect(resUnread.result).toBeUndefined()
  expect(resUnread.stops).toEqual(['source_unknown'])
  expect(unread.read).not.toHaveBeenCalled()
})
