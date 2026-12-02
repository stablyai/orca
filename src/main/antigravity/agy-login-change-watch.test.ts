import { chmod, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as AppEnvironment from '../../shared/app-lifecycle/app-environment'
import type { AntigravityKeychainRevision } from './native-macos-credentials'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  agyDirectLoginRevision,
  onAgyDirectLoginChanged,
  resetAgyDirectLoginRevisionForTesting
} from './agy-direct-login-revision'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { antigravityHostCatalogFingerprints } from './antigravity-host-acp'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { AgentModelCatalogUnavailableError } from '../native-chat/agent-model-catalog/agent-model-catalog-unavailable'

const state = vi.hoisted(() => ({
  home: '',
  forceFileStore: true,
  keychainRevision: undefined as AntigravityKeychainRevision | null | undefined | 'throw'
}))

vi.mock('../../shared/app-lifecycle/app-environment', async (original) => {
  const actual = await original<typeof AppEnvironment>()
  return {
    ...actual,
    getAppEnvironment: () => ({
      ...actual.getAppEnvironment(),
      getPath: (name: string) =>
        name === 'home' ? state.home : actual.getAppEnvironment().getPath(name as never)
    })
  }
})

vi.mock('./native-windows-credentials', async (original) => ({
  ...(await original<object>()),
  getAntigravityWindowsHome: () => state.home
}))

vi.mock('./native-file-credentials', async (original) => ({
  ...(await original<object>()),
  forcesAntigravityFileStore: () => state.forceFileStore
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
    expect(antigravityChatSignIn.get().revision).toBe(signInBefore)

    // A malformed / partial write is treated as unreadable, never as a sign-in, and preserves
    // the previous verified grant baseline so a later valid switch still registers.
    const countAfterRefresh = revisions.length
    await writePrivateToken(tokenPath, '{truncated')
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThan(countAfterRefresh), {
      timeout: 3_000
    })
    expect(agyDirectLoginRevision()).toBe(0)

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
    expect(antigravityChatSignIn.get().revision).toBeGreaterThan(signInBefore)
    expect(agentModelCatalogStore.failure(hostFingerprint!)).toBeNull()

    // Logout removes the token file: notifies Settings followers without bumping directLoginRevision.
    const countAfterSwitch = revisions.length
    await rm(tokenPath)
    await vi.waitFor(() => expect(revisions.length).toBeGreaterThan(countAfterSwitch), {
      timeout: 3_000
    })
    expect(agyDirectLoginRevision()).toBe(1)
  } finally {
    follow.release()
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

  // Initial login on Account A (cdat A).
  state.keychainRevision = {
    fingerprint: 'fp-a1',
    createdAt: '20261202100000Z',
    stableFrom: Date.now() - 5_000,
    settled: true
  }
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(0)

  // In-place OAuth token refresh: mdat/fingerprint changes and write is unsettled, but cdat stays A.
  state.keychainRevision = {
    fingerprint: 'fp-a2',
    createdAt: '20261202100000Z',
    stableFrom: Date.now() + 500,
    settled: false
  }
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(0)

  // Writing a fallback token file while macOS keychain holds an item must not release holds.
  await writePrivateToken(
    tokenPath,
    tokenPayload({ accessToken: 'tok-fallback', refreshToken: 'ref-fallback', subject: 'other' })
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
    stableFrom: Date.now() - 5_000,
    settled: true
  }
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(1)

  // A subsequent token refresh on B keeps cdat B: no extra bump.
  state.keychainRevision = {
    fingerprint: 'fp-b2',
    createdAt: '20261202184142Z',
    stableFrom: Date.now() - 5_000,
    settled: true
  }
  await publishAgyLoginStoreChange(await readBoth(), () => true)
  expect(agyDirectLoginRevision()).toBe(1)
})

it('detects a switch that occurred after launch baseline before the watcher attached', async () => {
  const tokenPath = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  await writePrivateToken(
    tokenPath,
    tokenPayload({ accessToken: 'tok-a', refreshToken: 'ref-a', subject: 'acct-a' })
  )
  // Launch seeds baseline on Account A before any usage-limit watcher starts.
  await reconcileAgyDirectLoginFromDisk({ skipIdleRestart: true })
  expect(agyDirectLoginRevision()).toBe(0)

  // User switches to Account B before the watcher attaches.
  await writePrivateToken(
    tokenPath,
    tokenPayload({ accessToken: 'tok-b', refreshToken: 'ref-b', subject: 'acct-b' })
  )

  const follow = followAgyLoginChanges(() => {})
  try {
    await follow.ready
    expect(agyDirectLoginRevision()).toBe(1)
  } finally {
    follow.release()
  }
})

it('deduplicates in-app sign-in reconciliation with the watcher and skips when a saved account is selected', async () => {
  const tokenPath = join(tempHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  await writePrivateToken(
    tokenPath,
    tokenPayload({ accessToken: 'tok-a', refreshToken: 'ref-a', subject: 'acct-a' })
  )
  const events: { skipIdleRestart?: boolean }[] = []
  const stop = onAgyDirectLoginChanged((opts) => events.push(opts))
  const follow = followAgyLoginChanges(() => {})
  try {
    await follow.ready
    expect(agyDirectLoginRevision()).toBe(0)

    // Re-signing in with the exact same grant does not bump.
    await reconcileAgyLoginWatchAfterInAppSignIn()
    expect(agyDirectLoginRevision()).toBe(0)

    // In-app sign-in writes Account B and reconciles once with skipIdleRestart: true.
    await writePrivateToken(
      tokenPath,
      tokenPayload({ accessToken: 'tok-b', refreshToken: 'ref-b', subject: 'acct-b' })
    )
    await reconcileAgyLoginWatchAfterInAppSignIn()
    expect(agyDirectLoginRevision()).toBe(1)
    expect(events).toEqual([{ skipIdleRestart: true }])

    // Even if the watcher subsequently observes the same file, it does not double-bump.
    await new Promise((resolve) => setTimeout(resolve, 650))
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
