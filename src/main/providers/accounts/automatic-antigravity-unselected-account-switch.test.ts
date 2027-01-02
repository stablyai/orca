// @orca-isolated-worker -- Isolates fake app paths and AGY_HOST_SELECTION.
import { afterEach, expect, it } from 'vitest'
import {
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot
} from '#shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import { readAgySwitchBackups } from '../../antigravity/accounts/agy-quota-group'
import {
  ANTIGRAVITY_AUTH_ACCOUNT_IDS,
  agyUsageLimitAccounts,
  antigravityBillingAccountId
} from '../../antigravity/accounts/agy-usage-limit-accounts'
import {
  noteAgyDirectLoginChanged,
  resetAgyDirectLoginRevisionForTesting
} from '../../antigravity/login/agy-direct-login-revision'
import { credential } from '../../antigravity/accounts/native-account-test-fixtures'
import { parseAntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { UsageLimitAccountHolds } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import {
  UNSELECTED_AGY_SOURCE,
  agyCutId,
  queuedAgyChanges,
  readAgySwitchCuts
} from './automatic-antigravity-quota-cuts'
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

afterEach(() => {
  resetAgyDirectLoginRevisionForTesting()
})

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

it('records the walk root for a late unselected request queued after preparation scan and enables onward switching from B', async () => {
  let latePromise: Promise<Awaited<ReturnType<typeof h.runSwitch>>> | undefined
  let queuedLate = false
  let lateCut!: Awaited<ReturnType<typeof h.makeCut>>
  const h = await createAgyHarness({
    accounts: [
      storedAccount('a', SOURCE),
      storedAccount('b', DESTINATION),
      storedAccount('c', THIRD)
    ],
    selectedAccountId: null,
    nativeCredentials: SOURCE,
    onFlushState: async () => {
      if (queuedLate) {
        return
      }
      queuedLate = true
      latePromise = h.runSwitch([lateCut])
      // Let latePromise finish readSelection() and enter waiting before the first switch commits.
      for (let i = 0; i < 6; i += 1) {
        await Promise.resolve()
      }
    }
  })
  const earlyCut = await h.makeCut(
    'chat-early-unselected',
    ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal,
    MODEL,
    RESET,
    { route: 'unknown', sourceProof: { kind: 'unknown' } }
  )
  lateCut = await h.makeCut(
    'chat-late-unselected',
    ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal,
    MODEL,
    RESET,
    { route: 'unknown', sourceProof: { kind: 'unknown' } }
  )

  const earlyResult = await h.runSwitch([earlyCut])
  expect(earlyResult).toMatchObject({ movedTo: 'b@example.invalid' })
  expect(latePromise).toBeDefined()
  expect(await latePromise).toBeUndefined()
  expect(h.vault().selectedAccountId).toBe('b')

  const lateRoot = readHandledSwitchRoot(
    readAutomaticAccountSwitchHandledCuts(h.settings(), 'antigravity'),
    agyCutId(lateCut)
  )
  expect(lateRoot.present).toBe(true)
  expect([...lateRoot.visited]).toEqual(['a'])

  // Continuation on B now fails quota: onward switch must advance from B to C using the recorded walk root.
  const onwardCut = {
    ...lateCut,
    onward: { accountId: 'b', signedOutAt: NOW + 10, cause: 'quota' as const, resetsAt: RESET }
  }
  expect(await h.runSwitch([onwardCut], NOW + 20)).toMatchObject({
    movedTo: 'c@example.invalid'
  })
  expect(h.vault().selectedAccountId).toBe('c')
  expect(await h.tokenContents()).toBe(THIRD)
})

it('rejects stale direct-login revisions before falling back to the live matched account, while allowing the current revision', async () => {
  resetAgyDirectLoginRevisionForTesting('test-boot')
  noteAgyDirectLoginChanged()
  const rev1Id = antigravityBillingAccountId(undefined, '', true)
  expect(rev1Id).toBe('auth:oauth-personal:boot:test-boot:1')

  const h = await createAgyHarness({
    accounts: [
      storedAccount('a', SOURCE),
      storedAccount('b', DESTINATION),
      storedAccount('c', THIRD)
    ],
    selectedAccountId: null,
    nativeCredentials: DESTINATION
  })
  const rev0Cut = await h.makeCut(
    'chat-rev0',
    ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthPersonal,
    MODEL,
    RESET,
    { route: 'unknown', sourceProof: { kind: 'unknown' } }
  )
  const rev1Cut = await h.makeCut('chat-rev1', rev1Id, MODEL, RESET, {
    route: 'unknown',
    sourceProof: { kind: 'unknown' }
  })
  const queuedAtRev1 = readAgySwitchCuts(
    {
      provider: 'antigravity',
      hostId: 'local',
      cuts: [rev1Cut],
      isCurrent: () => true,
      commitAtCut: async (_, run) => run()
    },
    h.settings(),
    NOW,
    UNSELECTED_AGY_SOURCE
  ).cuts
  expect(queuedAtRev1).toHaveLength(1)

  // External sign-in changes native login to B at direct-login revision 2 while selectedAccountId stays null.
  noteAgyDirectLoginChanged()
  const rev2Id = antigravityBillingAccountId(undefined, '', true)
  expect(rev2Id).toBe('auth:oauth-personal:boot:test-boot:2')

  expect(agyCutAccount(rev0Cut, 'b')).toBeUndefined()
  expect(agyCutAccount(rev1Cut, 'b')).toBeUndefined()
  expect(await h.runSwitch([rev1Cut])).toBeUndefined()
  expect(h.stops).toEqual(['source_unknown'])
  expect(h.vault().selectedAccountId).toBeNull()
  expect(await h.tokenContents()).toBe(DESTINATION)

  // A request queued under revision 1 must also be ignored by queuedAgyChanges once revision advances to 2.
  const waiting = new Set([{ cuts: queuedAtRev1, isCurrent: () => true }])
  expect(
    queuedAgyChanges(waiting, 'b', rev1Cut.home, h.settings(), NOW, new Set(), true).walkUpdates
  ).toEqual([])

  // A cut matching the current direct-login revision 2 still resolves to B and switches off B to next backup C.
  const rev2Cut = await h.makeCut('chat-rev2', rev2Id, MODEL, RESET, {
    route: 'unknown',
    sourceProof: { kind: 'unknown' }
  })
  expect(agyCutAccount(rev2Cut, 'b')).toBe('b')
  const switched = await h.runSwitch([rev2Cut])
  expect(switched).toMatchObject({ movedTo: 'c@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('c')
  expect(await h.tokenContents()).toBe(THIRD)
})
