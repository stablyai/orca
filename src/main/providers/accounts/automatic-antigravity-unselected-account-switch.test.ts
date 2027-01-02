// @orca-isolated-worker -- Isolates fake app paths and AGY_HOST_SELECTION.
import { expect, it } from 'vitest'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import { readAgySwitchBackups } from '../../antigravity/accounts/agy-quota-group'
import {
  ANTIGRAVITY_AUTH_ACCOUNT_IDS,
  agyUsageLimitAccounts
} from '../../antigravity/accounts/agy-usage-limit-accounts'
import { credential } from '../../antigravity/accounts/native-account-test-fixtures'
import { parseAntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import { readAgySwitchCuts } from './automatic-antigravity-quota-cuts'
import { agyCutAccount } from './automatic-switch-adapter'
import {
  DESTINATION,
  RESET,
  SOURCE,
  THIRD,
  storedAccount
} from './automatic-antigravity-account-switch.test-fixture'
import { createAgyHarness } from './automatic-antigravity-account-switch.test-support'

const MODEL = 'gemini-4-neon-high'

it('switches off a matched unselected active account for pre-fix auth:oauth-personal chats and frees the hold on the backup', async () => {
  const h = await createAgyHarness({
    selectedAccountId: null,
    nativeCredentials: SOURCE,
    onSwitched: () => AGY_HOST_SELECTION.note(h.vault())
  })
  AGY_HOST_SELECTION.note(h.vault())
  const cut = await h.makeCut(THREAD, ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal, MODEL, RESET, {
    route: 'unknown',
    sourceProof: { kind: 'unknown' }
  })

  const backups = readAgySwitchBackups(
    h.vault(),
    parseAntigravityNativeCredential,
    new Set(),
    NOW,
    'a'
  )
  expect(backups).toMatchObject({
    selectedAccountId: 'a',
    explicitSelection: false
  })
  expect(backups?.backups.map((entry) => entry.account.id)).toEqual(['b', 'c'])
  expect(agyCutAccount(cut)).toBeUndefined()
  expect(agyCutAccount(cut, 'a')).toBe('a')
  const { cuts } = readAgySwitchCuts(
    {
      provider: 'antigravity',
      hostId: 'local',
      cuts: [cut],
      isCurrent: () => true,
      commitAtCut: async (_, run) => run()
    },
    h.settings(),
    NOW,
    'a'
  )
  expect(cuts).toHaveLength(1)
  expect(cuts[0]?.source).toBe('a')

  const accounts = agyUsageLimitAccounts()
  const holds = new UsageLimitAccountHolds()
  const attributionHost = {
    store: { getRecord: (id: string) => (id === THREAD ? cut.record : null) },
    launchAccountHome: async () => cut.home,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      launchAccountId: accounts.launchAccountId,
      normalizeHitAccountId: accounts.normalizeHitAccountId,
      accountWitness: accounts.witness,
      accountLabel: accounts.accountLabel
    }
  }
  holds.beginPass(NOW)
  await holds.attribute(THREAD, attributionHost, cut.cut, NOW)
  expect(holds.movedAndDue(THREAD, cut.cut, NOW)).toBe(false)

  const result = await h.runSwitch([cut])
  expect(result).toMatchObject({ movedTo: 'b@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('b')
  expect(await h.tokenContents()).toBe(DESTINATION)
  // Unproven pre-fix cuts route off A without fabricating a cooldown on A.
  expect(h.settings().accountCooldowns?.antigravity).toEqual({})

  // Once switched onto B, attribution releases the pre-fix auth:oauth-personal hold to resume on B.
  holds.beginPass(NOW + 100)
  await holds.attribute(THREAD, attributionHost, cut.cut, NOW + 100)
  expect(holds.movedAndDue(THREAD, cut.cut, NOW + 100)).toBe(true)
})

it('reports the skip reason when selectedAccountId is null, activeAccountId matches, and all backups are paused', async () => {
  const h = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
    selectedAccountId: null,
    nativeCredentials: SOURCE
  })
  h.setPaused(['b'])
  const cut = await h.makeCut(THREAD, ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal, MODEL, RESET, {
    route: 'unknown',
    sourceProof: { kind: 'unknown' }
  })

  expect(await h.runSwitch([cut])).toMatchObject({
    reasons: [expect.objectContaining({ reason: 'all-paused' })]
  })
  expect(h.vault().selectedAccountId).toBeNull()
  expect(await h.tokenContents()).toBe(SOURCE)
})

it('fails closed when selectedAccountId and activeAccountId are both null (unmatched external login)', async () => {
  const unmatched = credential('external', 9)
  const h = await createAgyHarness({
    selectedAccountId: null,
    nativeCredentials: unmatched
  })
  const cut = await h.makeCut(THREAD, ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal, MODEL, RESET, {
    route: 'unknown',
    sourceProof: { kind: 'unknown' }
  })

  expect(
    readAgySwitchBackups(h.vault(), parseAntigravityNativeCredential, new Set(), NOW, null)
  ).toBeUndefined()
  expect(await h.runSwitch([cut])).toBeUndefined()
  expect(h.stops).toEqual(['source_unknown'])
  expect(h.vault().selectedAccountId).toBeNull()
  expect(await h.tokenContents()).toBe(unmatched)
})

it('never misattributes unknown cuts when selectedAccountId is set, login is unrecognized, or cut names another saved account', async () => {
  // 1. selectedAccountId !== null + route: 'unknown' must fail closed without switching.
  const selectedHarness = await createAgyHarness({
    selectedAccountId: 'a',
    nativeCredentials: SOURCE
  })
  const unknownSelectedCut = await selectedHarness.makeCut(
    'chat-selected-unknown',
    ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal,
    MODEL,
    RESET,
    { route: 'unknown', sourceProof: { kind: 'unknown' } }
  )
  expect(await selectedHarness.runSwitch([unknownSelectedCut])).toBeUndefined()
  expect(selectedHarness.stops).toEqual(['source_unknown'])
  expect(selectedHarness.vault().selectedAccountId).toBe('a')
  expect(await selectedHarness.tokenContents()).toBe(SOURCE)

  // 2. selectedAccountId === null + unrecognized '?' login must fail closed.
  const unrecognizedHarness = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
    selectedAccountId: null,
    nativeCredentials: SOURCE
  })
  const unrecognizedCut = await unrecognizedHarness.makeCut('chat-unnamed', '?', MODEL, RESET, {
    route: 'unknown',
    sourceProof: { kind: 'unknown' }
  })
  expect(agyCutAccount(unrecognizedCut, 'a')).toBeUndefined()
  expect(await unrecognizedHarness.runSwitch([unrecognizedCut])).toBeUndefined()
  expect(unrecognizedHarness.stops).toEqual(['source_unknown'])
  expect(unrecognizedHarness.vault().selectedAccountId).toBeNull()

  // 3. selectedAccountId === null + concrete saved accountId 'c' must never be rewritten to active 'a'.
  const otherAccountHarness = await createAgyHarness({
    accounts: [
      storedAccount('a', SOURCE),
      storedAccount('b', DESTINATION),
      storedAccount('c', THIRD)
    ],
    selectedAccountId: null,
    nativeCredentials: SOURCE
  })
  const otherCut = await otherAccountHarness.makeCut('chat-other-saved', 'c', MODEL, RESET, {
    route: 'managed',
    sourceProof: { kind: 'managed', accountId: 'c' }
  })
  expect(agyCutAccount(otherCut, 'a')).toBe('c')
  expect(await otherAccountHarness.runSwitch([otherCut])).toBeUndefined()
  expect(otherAccountHarness.vault().selectedAccountId).toBeNull()
  expect(await otherAccountHarness.tokenContents()).toBe(SOURCE)
})
