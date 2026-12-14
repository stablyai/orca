import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as AppEnvironment from '../../shared/app-lifecycle/app-environment'
import type { AntigravityKeychainRevision } from './native-macos-credentials'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  agyDirectLoginRevision,
  agyDirectSharedServerRevision,
  observeAgyDirectLoginGrant,
  onAgyDirectLoginChanged,
  onAgySharedServersRetire,
  resetAgyDirectLoginRevisionForTesting,
  type AgySharedServerRetireScope
} from './agy-direct-login-revision'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { antigravityHostCatalogFingerprints } from './antigravity-host-acp'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { AgentModelCatalogUnavailableError } from '../native-chat/agent-model-catalog/agent-model-catalog-unavailable'

const FIXED_NOW = 1_750_000_000_000

const state = vi.hoisted(
  (): {
    home: string
    forceFileStore: boolean
    keychainRevision: AntigravityKeychainRevision | null | undefined | 'throw'
  } => ({
    home: '',
    forceFileStore: true,
    keychainRevision: undefined
  })
)

vi.mock('../../shared/app-lifecycle/app-environment', async (original) => {
  const actual = await original<typeof AppEnvironment>()
  type AppPathName = Parameters<ReturnType<typeof AppEnvironment.getAppEnvironment>['getPath']>[0]
  return {
    ...actual,
    getAppEnvironment: () => ({
      ...actual.getAppEnvironment(),
      getPath: (name: AppPathName) =>
        name === 'home' ? state.home : actual.getAppEnvironment().getPath(name)
    })
  }
})

vi.mock('./native-windows-credentials', async (original) => ({
  ...(await original<object>()),
  getAntigravityWindowsHome: () => state.home
}))

vi.mock('./native-file-credentials', async (original) => ({
  ...(await original<object>()),
  forcesAntigravityFileStore: () => state.forceFileStore,
  antigravityUsesFileStoreAsync: async () => state.forceFileStore
}))

vi.mock('./native-macos-credentials', async (original) => ({
  ...(await original<object>()),
  readAntigravityMacOSCredentialRevision: async () => {
    if (state.keychainRevision === 'throw') {
      throw new Error('keychain timed out')
    }
    return state.keychainRevision ?? null
  }
}))

const { followAgyLoginChanges, reconcileAgyLoginWatchAfterInAppSignIn } =
  await import('./agy-login-change-watch')
const {
  agyLoginStores,
  publishAgyLoginStoreChange,
  readAgyLoginStoreSnapshot,
  reconcileAgyDirectLoginFromDisk,
  resolveEffectiveDirectLoginSnapshot
} = await import('./agy-login-store-snapshot')

const tokenPayload = (args: {
  accessToken: string
  refreshToken: string
  subject?: string
}): string => {
  const idToken = args.subject
    ? `eyJhbGciOiJub25lIn0.${Buffer.from(
        JSON.stringify({
          iss: 'https://accounts.google.com',
          sub: args.subject,
          email: `${args.subject}@example.com`,
          email_verified: true
        })
      ).toString('base64url')}.sig`
    : undefined
  return JSON.stringify({
    auth_method: 'oauth-personal',
    ...(idToken ? { id_token: idToken } : {}),
    token: {
      access_token: args.accessToken,
      refresh_token: args.refreshToken,
      expiry: '2099-01-01T00:00:00Z'
    }
  })
}

async function writePrivateToken(path: string, contents: string): Promise<void> {
  await writeFile(path, contents, { mode: 0o600 })
  if (process.platform !== 'win32') {
    await chmod(path, 0o600)
  }
}

let tempHome = ''

beforeEach(async () => {
  tempHome = await mkdtemp(join(tmpdir(), 'agy-login-watch-'))
  state.home = tempHome
  state.forceFileStore = true
  state.keychainRevision = null
  await mkdir(join(tempHome, '.gemini', 'antigravity-cli'), { recursive: true })
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  resetAgyDirectLoginRevisionForTesting()
})

afterEach(async () => {
  vi.restoreAllMocks()
  resetAgyDirectLoginRevisionForTesting()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  if (tempHome) {
    await rm(tempHome, { recursive: true, force: true })
    tempHome = ''
  }
})

it('treats an external file-store account switch as a direct login change, but ignores token refreshes, invalid reads, and logout', async () => {
  const tokenPath = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  await writePrivateToken(
    tokenPath,
    tokenPayload({ accessToken: 'tok-1', refreshToken: 'ref-a', subject: 'acct-a' })
  )

  const revisions: number[] = []
  const retireScopes: AgySharedServerRetireScope[] = []
  const stopRetire = onAgySharedServersRetire((scope) => retireScopes.push(scope))
  const follow = followAgyLoginChanges((rev) => revisions.push(rev))
  try {
    await follow.ready
    const [hostFingerprint] = antigravityHostCatalogFingerprints(tempHome)
    agentModelCatalogStore.probeFailed(
      hostFingerprint!,
      'antigravity',
      new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
    )
    const signInBefore = antigravityChatSignIn.get().revision

    // Token refresh keeps the same refresh_token (even when id_token is omitted): notifies Settings
    // followers without bumping directLoginRevision or releasing usage-limit holds.
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-2', refreshToken: 'ref-a' })
    )
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThanOrEqual(1), { timeout: 3_000 })
    expect(agyDirectLoginRevision()).toBe(0)
    expect(agyDirectSharedServerRevision()).toBe(0)
    expect(retireScopes).toEqual([])
    expect(antigravityChatSignIn.get().revision).toBe(signInBefore)

    // A malformed / partial write is treated as unreadable, never as a sign-in, and preserves
    // the previous verified grant baseline so a later valid switch still registers.
    const countAfterRefresh = revisions.length
    await writePrivateToken(tokenPath, '{truncated')
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThan(countAfterRefresh), {
      timeout: 3_000
    })
    expect(agyDirectLoginRevision()).toBe(0)
    expect(agyDirectSharedServerRevision()).toBe(0)

    // Switching to another Google account writes a new refresh_token: advances directLoginRevision,
    // bumps antigravityChatSignIn, and clears stale notSignedIn catalog failures.
    const countAfterInvalid = revisions.length
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-3', refreshToken: 'ref-b', subject: 'acct-b' })
    )
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThan(countAfterInvalid), {
      timeout: 3_000
    })
    expect(agyDirectLoginRevision()).toBe(1)
    expect(agyDirectSharedServerRevision()).toBe(1)
    expect(retireScopes).toEqual(['direct'])
    expect(antigravityChatSignIn.get().revision).toBeGreaterThan(signInBefore)
    expect(agentModelCatalogStore.failure(hostFingerprint!)).toBeNull()

    // Logout removes the token file: retires pooled direct shared servers, drops signedIn auth
    // to unknown, and bumps directSharedServerRevision without bumping directLoginRevision.
    const countAfterSwitch = revisions.length
    antigravityChatSignIn.set({ auth: 'signedIn', flow: null })
    const signInBeforeLogout = antigravityChatSignIn.get().revision
    await rm(tokenPath)
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThan(countAfterSwitch), {
      timeout: 3_000
    })
    expect(agyDirectLoginRevision()).toBe(1)
    expect(agyDirectSharedServerRevision()).toBe(2)
    expect(retireScopes).toEqual(['direct', 'direct'])
    expect(antigravityChatSignIn.get().revision).toBeGreaterThan(signInBeforeLogout)
    expect(antigravityChatSignIn.get().value.auth).toBe('unknown')

    // Logging back in (even to the same account with a fresh refresh_token) bumps once.
    const countAfterLogout = revisions.length
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-4', refreshToken: 'ref-b-new', subject: 'acct-b' })
    )
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThan(countAfterLogout), {
      timeout: 3_000
    })
    expect(agyDirectLoginRevision()).toBe(2)
    expect(agyDirectSharedServerRevision()).toBe(3)
    expect(retireScopes).toEqual(['direct', 'direct', 'direct'])
  } finally {
    follow.release()
    stopRetire()
  }
})

it('on macOS keychain, ignores mdat-only token refreshes, uncertain same-cdat reads, and inactive fallback files, but detects cdat changes across transient unreadable reads', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  state.forceFileStore = false
  const stores = agyLoginStores(tempHome)
  const fileStore = stores.find((s) => !s.keychain)!
  const keychainStore = stores.find((s) => s.keychain)!
  const tokenPath = join(fileStore.dir, fileStore.file)

  const readBoth = async () => {
    const snapshots = new Map([
      [fileStore.dir, await readAgyLoginStoreSnapshot(fileStore)],
      [keychainStore.dir, await readAgyLoginStoreSnapshot(keychainStore)]
    ])
    return resolveEffectiveDirectLoginSnapshot(stores, snapshots)
  }

  // While the keychain store has not been read yet (partial seen map), resolution returns
  // undefined rather than falling through to an inactive fallback token file.
  await writePrivateToken(
    tokenPath,
    tokenPayload({ accessToken: 'tok-fallback', refreshToken: 'ref-fallback', subject: 'other' })
  )
  const fileOnly = new Map([[fileStore.dir, await readAgyLoginStoreSnapshot(fileStore)]])
  expect(resolveEffectiveDirectLoginSnapshot(stores, fileOnly)).toBeUndefined()

  // Initial login on Account A (cdat A).
  state.keychainRevision = {
    fingerprint: 'fp-a1',
    createdAt: '20261202100000Z',
    stableFrom: FIXED_NOW - 5_000,
    settled: true
  }
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(0)

  // A keychain item whose cdat failed to parse is treated as unreadable (not a logout),
  // preserving baseline A so the next good read with cdat A does not falsely bump.
  state.keychainRevision = {
    fingerprint: 'fp-no-cdat',
    stableFrom: FIXED_NOW - 5_000,
    settled: true
  }
  const missingCdat = await readAgyLoginStoreSnapshot(keychainStore)
  expect(missingCdat.readable).toBe(false)
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(0)

  // In-place OAuth token refresh: mdat/fingerprint changes and write is unsettled, but cdat stays A.
  state.keychainRevision = {
    fingerprint: 'fp-a2',
    createdAt: '20261202100000Z',
    stableFrom: FIXED_NOW + 500,
    settled: false
  }
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(0)

  // Writing a fallback token file while macOS keychain holds an item must not release holds.
  await writePrivateToken(
    tokenPath,
    tokenPayload({
      accessToken: 'tok-fallback-2',
      refreshToken: 'ref-fallback-2',
      subject: 'other'
    })
  )
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(0)

  // Transient keychain timeout / unreadable read must not bump and must keep baseline A.
  state.keychainRevision = 'throw'
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(0)

  // Real account switch recreates the keychain item with a new cdat (B): bumps once.
  state.keychainRevision = {
    fingerprint: 'fp-b1',
    createdAt: '20261202184142Z',
    stableFrom: FIXED_NOW - 5_000,
    settled: true
  }
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(1)

  // A subsequent token refresh on B keeps cdat B: no extra bump.
  state.keychainRevision = {
    fingerprint: 'fp-b2',
    createdAt: '20261202184142Z',
    stableFrom: FIXED_NOW - 5_000,
    settled: true
  }
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(1)
})

it('detects a switch that occurred after launch baseline before the watcher attached, and restarts idle chats on launch reconcile', async () => {
  const tokenPath = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  await writePrivateToken(
    tokenPath,
    tokenPayload({ accessToken: 'tok-a', refreshToken: 'ref-a', subject: 'acct-a' })
  )
  const events: { skipIdleRestart?: boolean }[] = []
  const stop = onAgyDirectLoginChanged((opts) => events.push(opts))
  try {
    // First launch seeds baseline on Account A before any usage-limit watcher starts.
    await reconcileAgyDirectLoginFromDisk()
    expect(agyDirectLoginRevision()).toBe(0)
    expect(events).toEqual([])

    // User switches to Account B before a watcher attaches; another launch detects it and
    // notifies without skipIdleRestart so other idle agy chats are evicted too.
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-b', refreshToken: 'ref-b', subject: 'acct-b' })
    )
    const signInBefore = antigravityChatSignIn.get().revision
    await reconcileAgyDirectLoginFromDisk()
    expect(agyDirectLoginRevision()).toBe(1)
    expect(events).toEqual([{}])
    expect(antigravityChatSignIn.get().revision).toBeGreaterThan(signInBefore)

    // User switches again to Account C before the watcher attaches; watcher attach detects it.
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-c', refreshToken: 'ref-c', subject: 'acct-c' })
    )
    const follow = followAgyLoginChanges(() => {})
    try {
      await follow.ready
      expect(agyDirectLoginRevision()).toBe(2)
    } finally {
      follow.release()
    }
  } finally {
    stop()
  }
})

it('does not flip signedOut to unknown on mere watcher attach when no login change occurred', async () => {
  antigravityChatSignIn.set({ auth: 'signedOut', flow: null })
  const retireScopes: AgySharedServerRetireScope[] = []
  const stopRetire = onAgySharedServersRetire((scope) => retireScopes.push(scope))
  const follow = followAgyLoginChanges(() => {})
  try {
    await follow.ready
    expect(antigravityChatSignIn.get().value.auth).toBe('signedOut')
    expect(agyDirectLoginRevision()).toBe(0)
    expect(agyDirectSharedServerRevision()).toBe(1)
    expect(retireScopes).toEqual(['direct'])

    // Repeated signed-out observation stays a no-op once baseline is already null.
    const beforeNotify = vi.fn()
    expect(observeAgyDirectLoginGrant(null, {}, beforeNotify)).toBe(false)
    expect(beforeNotify).not.toHaveBeenCalled()
    expect(agyDirectSharedServerRevision()).toBe(1)
    expect(retireScopes).toEqual(['direct'])
  } finally {
    follow.release()
    stopRetire()
  }
})

it('forces one bump on in-app macOS keychain sign-in even when cdat is unchanged, without double-bumping', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  state.forceFileStore = false
  state.keychainRevision = {
    fingerprint: 'fp-a1',
    createdAt: '20261202100000Z',
    stableFrom: FIXED_NOW - 5_000,
    settled: true
  }
  const events: { skipIdleRestart?: boolean }[] = []
  const stop = onAgyDirectLoginChanged((opts) => events.push(opts))
  const follow = followAgyLoginChanges(() => {})
  try {
    await follow.ready
    expect(agyDirectLoginRevision()).toBe(0)

    // In-app `agy acp --login` uses `add-generic-password -U`, updating mdat while keeping cdat.
    state.keychainRevision = {
      fingerprint: 'fp-b1',
      createdAt: '20261202100000Z',
      stableFrom: FIXED_NOW - 5_000,
      settled: true
    }
    await reconcileAgyLoginWatchAfterInAppSignIn()
    expect(agyDirectLoginRevision()).toBe(1)
    expect(events).toEqual([{ skipIdleRestart: true }])

    // A later watcher read seeing the same cdat must not double-bump.
    const stores = agyLoginStores(tempHome)
    const snapshots = new Map(
      await Promise.all(
        stores.map(async (s) => [s.dir, await readAgyLoginStoreSnapshot(s)] as const)
      )
    )
    await publishAgyLoginStoreChange(
      resolveEffectiveDirectLoginSnapshot(stores, snapshots),
      () => true
    )
    expect(agyDirectLoginRevision()).toBe(1)
    expect(events).toHaveLength(1)
  } finally {
    follow.release()
    stop()
  }
})

it('deduplicates in-app sign-in reconciliation with the watcher and skips when a saved account is selected', async () => {
  const tokenPath = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  await writePrivateToken(
    tokenPath,
    tokenPayload({ accessToken: 'tok-a', refreshToken: 'ref-a', subject: 'acct-a' })
  )
  const events: { skipIdleRestart?: boolean }[] = []
  const revisions: number[] = []
  const stop = onAgyDirectLoginChanged((opts) => events.push(opts))
  const follow = followAgyLoginChanges((rev) => revisions.push(rev))
  try {
    await follow.ready
    expect(agyDirectLoginRevision()).toBe(0)

    // In-app sign-in writes Account B and reconciles once with skipIdleRestart: true.
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-b', refreshToken: 'ref-b', subject: 'acct-b' })
    )
    await reconcileAgyLoginWatchAfterInAppSignIn()
    expect(agyDirectLoginRevision()).toBe(1)
    expect(events).toEqual([{ skipIdleRestart: true }])

    // Even when the watcher subsequently processes a follow-up write for the same grant, it
    // does not double-bump directLoginRevision.
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-b-refreshed', refreshToken: 'ref-b', subject: 'acct-b' })
    )
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThanOrEqual(1), { timeout: 3_000 })
    expect(agyDirectLoginRevision()).toBe(1)
    expect(events).toHaveLength(1)

    // When an Orca saved account is selected, in-app sign-in reconciliation does not bump.
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'saved-1',
      accounts: [{ id: 'saved-1', email: 'saved@example.com' }]
    })
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-c', refreshToken: 'ref-c', subject: 'acct-c' })
    )
    await reconcileAgyLoginWatchAfterInAppSignIn()
    expect(agyDirectLoginRevision()).toBe(1)
  } finally {
    follow.release()
    stop()
  }
})

it('retires direct shared servers on sign-out without bumping directLoginRevision, and handles cold-attach signed-out without invalidating caches', async () => {
  const tokenPath = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  const stores = agyLoginStores(tempHome)
  const fileStore = stores.find((s) => !s.keychain)!
  const retireScopes: AgySharedServerRetireScope[] = []
  const stopRetire = onAgySharedServersRetire((scope) => retireScopes.push(scope))
  try {
    // Signed-in baseline seeds without bumping either revision or retiring servers.
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-1', refreshToken: 'ref-a', subject: 'acct-a' })
    )
    const signedInSnap = await readAgyLoginStoreSnapshot(fileStore)
    await publishAgyLoginStoreChange(signedInSnap, () => true)
    expect(agyDirectLoginRevision()).toBe(0)
    expect(agyDirectSharedServerRevision()).toBe(0)
    expect(retireScopes).toEqual([])

    // Removing the token file (signed-in -> signed-out) bumps directSharedServerRevision,
    // invalidates caches, and retires direct shared servers without bumping directLoginRevision.
    const signInBeforeLogout = antigravityChatSignIn.get().revision
    await rm(tokenPath)
    const signedOutSnap = await readAgyLoginStoreSnapshot(fileStore)
    await publishAgyLoginStoreChange(signedOutSnap, () => true)
    expect(agyDirectLoginRevision()).toBe(0)
    expect(agyDirectSharedServerRevision()).toBe(1)
    expect(retireScopes).toEqual(['direct'])
    expect(antigravityChatSignIn.get().revision).toBeGreaterThan(signInBeforeLogout)

    // Subsequent signed-out or unreadable observations do not flip signedOut to unknown.
    antigravityChatSignIn.set({ auth: 'signedOut', flow: null })
    const signInAfterLogout = antigravityChatSignIn.get().revision
    await publishAgyLoginStoreChange(signedOutSnap, () => true)
    await publishAgyLoginStoreChange(
      { contents: 'unreadable', grantId: null, readable: false, uncertain: false },
      () => true
    )
    expect(agyDirectLoginRevision()).toBe(0)
    expect(agyDirectSharedServerRevision()).toBe(1)
    expect(retireScopes).toEqual(['direct'])
    expect(antigravityChatSignIn.get().revision).toBe(signInAfterLogout)
    expect(antigravityChatSignIn.get().value.auth).toBe('signedOut')
  } finally {
    stopRetire()
  }
})

it('does not bump directLoginRevision for external writes while an Orca saved account is selected', async () => {
  AGY_HOST_SELECTION.note({
    selectedAccountId: 'saved-1',
    accounts: [{ id: 'saved-1', email: 'saved@example.com' }]
  })
  const tokenPath = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  await writePrivateToken(
    tokenPath,
    tokenPayload({ accessToken: 'tok-1', refreshToken: 'ref-a', subject: 'acct-a' })
  )

  const revisions: number[] = []
  const follow = followAgyLoginChanges((rev) => revisions.push(rev))
  try {
    await follow.ready
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-2', refreshToken: 'ref-b', subject: 'acct-b' })
    )
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThanOrEqual(1), { timeout: 3_000 })
    expect(agyDirectLoginRevision()).toBe(0)
  } finally {
    follow.release()
  }
})

it("counts agy's unified login as a stored file login and follows its rewrites", async () => {
  const dir = join(tempHome, '.gemini', 'antigravity-cli')
  const unifiedPath = join(dir, 'antigravity-oauth-token-unified')
  await writePrivateToken(unifiedPath, 'opaque-unified-login-1')
  await writeFile(join(dir, 'antigravity-oauth-token-unified-session'), '')
  const [fileStore] = agyLoginStores(tempHome)
  const opaque = await readAgyLoginStoreSnapshot(fileStore!)
  expect(opaque.contents).not.toBe('none')
  expect(opaque.readable).toBe(false)

  await writePrivateToken(
    unifiedPath,
    tokenPayload({ accessToken: 'tok-1', refreshToken: 'ref-u', subject: 'acct-u' })
  )
  const attributed = await readAgyLoginStoreSnapshot(fileStore!)
  expect(attributed.readable).toBe(true)
  expect(attributed.grantId).not.toBeNull()

  // A Mac back on its keychain after agy's hour on its files: the unified file left there is stale.
  state.forceFileStore = false
  expect((await readAgyLoginStoreSnapshot(fileStore!)).contents).toBe('none')
  state.forceFileStore = true
  // Without its session flag agy can't sign in from the unified token.
  await rm(join(dir, 'antigravity-oauth-token-unified-session'))
  expect((await readAgyLoginStoreSnapshot(fileStore!)).contents).toBe('none')
  await writeFile(join(dir, 'antigravity-oauth-token-unified-session'), '')

  const revisions: number[] = []
  const follow = followAgyLoginChanges((rev) => revisions.push(rev))
  try {
    await follow.ready
    await writePrivateToken(
      unifiedPath,
      tokenPayload({ accessToken: 'tok-2', refreshToken: 'ref-u2', subject: 'acct-u' })
    )
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThanOrEqual(1), { timeout: 3_000 })
  } finally {
    follow.release()
  }
})
