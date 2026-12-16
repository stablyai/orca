import { EventEmitter } from 'node:events'
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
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
import {
  antigravitySignInHoldsNativeLogin,
  startAntigravityChatSignIn
} from './antigravity-chat-sign-in'
import { antigravityHostCatalogFingerprints } from './antigravity-host-acp'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { AgentModelCatalogUnavailableError } from '../native-chat/agent-model-catalog/agent-model-catalog-unavailable'

const FIXED_NOW = 1_750_000_000_000

const state = vi.hoisted(
  (): {
    home: string
    forceFileStore: boolean
    keyringBypassed: boolean
    keychainRevision: AntigravityKeychainRevision | null | undefined | 'throw'
    keyring: Partial<Record<'legacy' | 'unified', string>> | 'locked'
    onKeyringRead?: (slot: 'legacy' | 'unified') => Promise<void> | void
    signInHoldReads: number
    agy: unknown
    spawns: number
    watches: number
    watchesOpen: number
    watchEvents: number
  } => ({
    home: '',
    forceFileStore: true,
    keyringBypassed: true,
    keychainRevision: undefined,
    keyring: {},
    signInHoldReads: 0,
    agy: undefined,
    spawns: 0,
    watches: 0,
    watchesOpen: 0,
    watchEvents: 0
  })
)

const readKeyring = async (slot: 'legacy' | 'unified') => {
  await state.onKeyringRead?.(slot)
  if (state.keyring === 'locked') {
    throw new Error('The Antigravity Linux keyring could not be accessed.')
  }
  const { parseAntigravityNativeCredential } = await import('./native-credential-codec')
  const raw = state.keyring[slot]
  return raw ? parseAntigravityNativeCredential(raw) : null
}

vi.mock('@orca/process-host', () => ({
  spawnProcess: () => {
    state.spawns += 1
    return state.agy
  }
}))

// Counts the watch asking whether a sign-in holds agy's login, which it does only for a moved flag.
vi.mock('./antigravity-chat-sign-in', async (original) => {
  const actual = await original<{ antigravitySignInReleased: () => Promise<void> | null }>()
  return {
    ...actual,
    antigravitySignInReleased: () => {
      state.signInHoldReads += 1
      return actual.antigravitySignInReleased()
    }
  }
})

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
  getAntigravityWindowsHome: () => state.home,
  readAntigravityWindowsCredential: (target: string) =>
    readKeyring(target === 'gemini:antigravity-unified' ? 'unified' : 'legacy')
}))

vi.mock('./native-file-credentials', async (original) => {
  const actual = await original<{ readAntigravityCredentialFile: (path: string) => unknown }>()
  return {
    ...actual,
    forcesAntigravityFileStore: () => state.forceFileStore,
    antigravityUsesFileStoreAsync: async () => state.keyringBypassed,
    // The Windows private-file read checks owner ACLs this host can't have.
    readAntigravityCredentialFile: (path: string) =>
      process.platform === 'win32'
        ? readFile(path, 'utf8')
        : actual.readAntigravityCredentialFile(path)
  }
})

vi.mock('./native-linux-credentials', async (original) => ({
  ...(await original<object>()),
  readAntigravityLinuxCredential: (options?: { slot?: 'legacy' | 'unified' }) =>
    readKeyring(options?.slot ?? 'legacy')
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

// The child owns production watches. Observe the same files here without depending on macOS
// directory FSEvents, whose delayed registration and blocking teardown motivated the child.
vi.mock('../filesystem/directory-entry-watch', async () => {
  const { watchFile, unwatchFile } = await import('node:fs')
  const { join } = await import('node:path')
  return {
    watchDirectoryEntries: (
      dir: string,
      names: readonly string[],
      onChange: (name: string | null) => void
    ) => {
      state.watches += 1
      state.watchesOpen += 1
      const releases = names.map((name) => {
        const path = join(dir, name)
        const changed = () => ((state.watchEvents += 1), onChange(name))
        watchFile(path, { persistent: false, interval: 25 }, changed)
        return () => unwatchFile(path, changed)
      })
      const close = () => ((state.watchesOpen -= 1), releases.forEach((release) => release()))
      return { close, ready: Promise.resolve() }
    }
  }
})

const { followAgyLoginChanges, reconcileAgyLoginWatchAfterInAppSignIn } =
  await import('./agy-login-change-watch')
const {
  agyLoginStores,
  publishAgyLoginStoreChange,
  readAgyLoginStoreSnapshot,
  reconcileAgyDirectLoginFromDisk,
  resolveEffectiveDirectLoginSnapshot
} = await import('./agy-login-store-snapshot')
const { resetAgyUnifiedFlagWatchForTesting } = await import('./agy-unified-flag-watch')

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
  state.keyringBypassed = true
  state.keychainRevision = null
  state.keyring = {}
  state.onKeyringRead = undefined
  state.signInHoldReads = 0
  await mkdir(join(tempHome, '.gemini', 'antigravity-cli'), { recursive: true })
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  resetAgyUnifiedFlagWatchForTesting()
  resetAgyDirectLoginRevisionForTesting()
})

afterEach(async () => {
  vi.restoreAllMocks()
  resetAgyUnifiedFlagWatchForTesting()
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
  const tokenPath = join(fileStore.dir, 'antigravity-oauth-token')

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

it('keeps a released watch for its linger, reading a login written meanwhile on the next follow', async () => {
  const tokenPath = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  await writePrivateToken(tokenPath, loginA())
  const revisions: number[] = []
  const first = followAgyLoginChanges(() => {}, 5_000)
  let second: ReturnType<typeof followAgyLoginChanges> | null = null
  try {
    await first.ready
    const [registered, events] = [state.watches, state.watchEvents]
    first.release()
    await writePrivateToken(tokenPath, loginB())
    await vi.waitFor(() => expect(state.watchEvents).toBeGreaterThan(events))
    // A chat launch reads the new login before anyone follows again.
    await reconcileAgyDirectLoginFromDisk()
    second = followAgyLoginChanges((rev) => revisions.push(rev), 50)
    await second.ready
    expect(state.watches).toBe(registered)
    await vi.waitFor(() => expect(revisions).toHaveLength(1), { timeout: 3_000 })
    expect(agyDirectLoginRevision()).toBe(1)
    second.release()
    await vi.waitFor(() => expect(state.watchesOpen).toBe(0))
  } finally {
    ;[first, second].forEach((follow) => follow?.release())
    followAgyLoginChanges(() => {}).release()
  }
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

it('follows the login slot the unified session flag selects in the file store, not an orphan unified token', async () => {
  const dir = join(tempHome, '.gemini', 'antigravity-cli')
  await writePrivateToken(
    join(dir, 'antigravity-oauth-token'),
    tokenPayload({ accessToken: 'tok-a', refreshToken: 'ref-a', subject: 'acct-a' })
  )
  await writePrivateToken(
    join(dir, 'antigravity-oauth-token-unified'),
    tokenPayload({ accessToken: 'tok-b', refreshToken: 'ref-b', subject: 'acct-b' })
  )
  const follow = followAgyLoginChanges(() => {})
  try {
    await follow.ready
    expect(agyDirectLoginRevision()).toBe(0)

    await writeFile(join(dir, 'antigravity-oauth-token-unified-session'), '')
    await vi.waitFor(() => expect(agyDirectLoginRevision()).toBe(1), { timeout: 3_000 })
    const [fileStore] = agyLoginStores(tempHome)
    const snapshot = await readAgyLoginStoreSnapshot(fileStore!)
    expect(snapshot.contents.startsWith('unified:')).toBe(true)
    expect(snapshot.grantId?.startsWith('file:unified:')).toBe(true)

    await rm(join(dir, 'antigravity-oauth-token-unified'))
    expect(await readAgyLoginStoreSnapshot(fileStore!)).toEqual({
      contents: 'none',
      grantId: null,
      readable: true,
      uncertain: false,
      slot: 'unified'
    })
  } finally {
    follow.release()
  }
})

const desktopFlag = () => join(tempHome, '.gemini', 'antigravity-unified-session')
const unifiedFile = () =>
  join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified')
const loginA = () =>
  tokenPayload({ accessToken: 'tok-a', refreshToken: 'ref-a', subject: 'acct-a' })
const loginB = () =>
  tokenPayload({ accessToken: 'tok-b', refreshToken: 'ref-b', subject: 'acct-b' })
const loginC = () =>
  tokenPayload({ accessToken: 'tok-c', refreshToken: 'ref-c', subject: 'acct-c' })

const watches: ReturnType<typeof followAgyLoginChanges>[] = []
function onDesktopKeyring(platform: NodeJS.Platform): () => number[] {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
  state.forceFileStore = false
  state.keyringBypassed = false
  let notified = 0
  const follow = followAgyLoginChanges(() => {
    notified += 1
  })
  watches.push(follow)
  return () => [agyDirectLoginRevision(), agyDirectSharedServerRevision(), notified]
}

afterEach(async () => {
  watches.splice(0).forEach((follow) => follow.release())
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
})

async function signInMovingFlag(exitCode: number, revisions: () => number[]): Promise<void> {
  const before = revisions()
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn()
  })
  state.agy = child
  state.spawns = 0
  startAntigravityChatSignIn(
    {
      agy: async () => ({ command: 'agy', env: {} }),
      signedIn: async () => {
        await reconcileAgyLoginWatchAfterInAppSignIn()
      }
    },
    'client'
  )
  await vi.waitFor(() => expect(state.spawns).toBe(1))
  await writeFile(desktopFlag(), '')
  await vi.waitFor(() => expect(state.signInHoldReads).toBe(1), { timeout: 3_000 })
  expect(antigravitySignInHoldsNativeLogin()).toBe(true)
  expect(revisions()).toEqual(before)
  child.emit('close', exitCode, null)
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
}

it.each(['linux', 'win32'] as const)(
  'on a %s desktop keyring, a moved flag counts a login only when the keyring item holds one and retires servers on sign-out',
  async (platform) => {
    state.keyring = { unified: loginB() }
    antigravityChatSignIn.set({ auth: 'signedOut', flow: null })
    const retireScopes: AgySharedServerRetireScope[] = []
    const stopRetire = onAgySharedServersRetire((scope) => retireScopes.push(scope))
    const revisions = onDesktopKeyring(platform)
    try {
      await watches[0]!.ready
      const [fingerprint] = antigravityHostCatalogFingerprints(tempHome)
      agentModelCatalogStore.probeFailed(
        fingerprint!,
        'antigravity',
        new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
      )
      expect(revisions()).toEqual([0, 1, 0])

      await writeFile(desktopFlag(), '')
      await vi.waitFor(() => expect(revisions()[2]).toBe(1), { timeout: 3_000 })
      expect(revisions()).toEqual([1, 2, 1])
      expect(antigravityChatSignIn.get().value.auth).toBe('unknown')
      expect(agentModelCatalogStore.failure(fingerprint!)).toBeNull()
      expect((await reconcileAgyDirectLoginFromDisk()).changed).toBe(false)

      antigravityChatSignIn.set({ auth: 'signedIn', flow: null })
      await rm(desktopFlag())
      await vi.waitFor(() => expect(revisions()[2]).toBe(2), { timeout: 3_000 })
      expect(revisions()).toEqual([1, 3, 2])
      expect(retireScopes).toEqual(['direct', 'direct', 'direct'])

      state.keyring = 'locked'
      antigravityChatSignIn.set({ auth: 'signedOut', flow: null })
      await writeFile(desktopFlag(), '')
      await vi.waitFor(() => expect(revisions()[2]).toBe(3), { timeout: 3_000 })
      // Moving to a locked slot retires the previous slot's pooled servers without counting a login or clearing signedOut.
      expect(revisions()).toEqual([1, 4, 3])
      expect(retireScopes).toEqual(['direct', 'direct', 'direct', 'direct'])
      expect(antigravityChatSignIn.get().value.auth).toBe('signedOut')
    } finally {
      stopRetire()
    }
  }
)

it.each(['linux', 'win32'] as const)(
  'on a %s desktop keyring, defers flag moves during in-app sign-in, masks stale fallback files across watcher release, and detects switching back to a legacy file',
  async (platform) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await writePrivateToken(
      join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'),
      loginA()
    )
    await writePrivateToken(unifiedFile(), loginC())
    state.keyring = { unified: loginB() }
    const revisions = onDesktopKeyring(platform)
    await watches[0]!.ready
    await signInMovingFlag(0, revisions)
    expect(agyDirectLoginRevision()).toBe(1)

    // Keyring masking persists across watcher release so reopening or launching never sees the stale fallback file.
    watches.splice(0).forEach((follow) => follow.release())
    expect((await reconcileAgyDirectLoginFromDisk()).changed).toBe(false)
    expect(agyDirectLoginRevision()).toBe(1)

    const revisionsAfterReopen = onDesktopKeyring(platform)
    await watches[0]!.ready
    await rm(unifiedFile())
    expect((await reconcileAgyDirectLoginFromDisk()).changed).toBe(false)
    expect(revisionsAfterReopen().slice(0, 2)).toEqual([1, 1])

    // Moving back to the legacy fallback file counts as a change even though loginA was the pre-sign-in baseline.
    await rm(desktopFlag())
    await vi.waitFor(() => expect(agyDirectLoginRevision()).toBe(2), { timeout: 3_000 })
    state.signInHoldReads = 0
    await signInMovingFlag(1, revisionsAfterReopen)
    await vi.waitFor(() => expect(agyDirectLoginRevision()).toBe(3), { timeout: 3_000 })
  }
)

it.each(['linux', 'win32'] as const)(
  'on a %s desktop keyring, masks a fallback file behind a locked keyring item until the item reads empty',
  async (platform) => {
    await writePrivateToken(unifiedFile(), loginC())
    state.keyring = 'locked'
    const revisions = onDesktopKeyring(platform)
    await watches[0]!.ready
    await writeFile(desktopFlag(), '')
    await vi.waitFor(() => expect(revisions()[2]).toBe(1), { timeout: 3_000 })
    expect(revisions()).toEqual([0, 2, 1])
    expect((await reconcileAgyDirectLoginFromDisk()).changed).toBe(false)

    state.keyring = {}
    await rm(desktopFlag())
    await vi.waitFor(() => expect(revisions()[2]).toBe(2), { timeout: 3_000 })
    await writeFile(desktopFlag(), '')
    await vi.waitFor(() => expect(revisions()).toEqual([1, 4, 3]), { timeout: 3_000 })
  }
)

it('discards a superseded keyring unreadable result after an in-app sign-in reconciles a newer grant', async () => {
  const legacyFile = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  let unifiedReadStarted!: () => void
  const unifiedReadReady = new Promise<void>((resolve) => {
    unifiedReadStarted = resolve
  })
  let releaseUnifiedRead!: () => void
  const unifiedReadGate = new Promise<void>((resolve) => {
    releaseUnifiedRead = resolve
  })
  state.keyring = 'locked'
  state.onKeyringRead = async (slot) => {
    if (slot === 'unified') {
      unifiedReadStarted()
      await unifiedReadGate
    }
  }
  const revisions = onDesktopKeyring('linux')
  await watches[0]!.ready
  await writeFile(desktopFlag(), '')
  await unifiedReadReady

  // In-app sign-in completes on the legacy file store while the unified keyring check is in flight.
  state.keyring = {}
  await rm(desktopFlag())
  await writePrivateToken(legacyFile, loginA())
  await reconcileAgyLoginWatchAfterInAppSignIn()
  const afterSignIn = revisions()
  expect(afterSignIn[0]).toBe(1)

  // The stale unified keyring check now fails as unreadable; it must be discarded without clearing
  // the newly verified legacy grant or retiring servers.
  state.keyring = 'locked'
  releaseUnifiedRead()
  expect((await reconcileAgyDirectLoginFromDisk()).changed).toBe(false)
  expect(revisions()).toEqual(afterSignIn)

  // A subsequent real slot move runs only after the superseded publishChanges exits, proving the
  // stale read neither retired servers nor emitted an extra follower notification.
  state.keyring = { unified: loginB() }
  await writeFile(desktopFlag(), '')
  await vi.waitFor(() => expect(revisions()[2]).toBe(afterSignIn[2]! + 1), { timeout: 3_000 })
  expect(revisions()).toEqual([afterSignIn[0]! + 1, afterSignIn[1]! + 1, afterSignIn[2]! + 1])
})
