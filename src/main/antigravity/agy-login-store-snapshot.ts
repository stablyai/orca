import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { getAntigravityWindowsHome } from './native-windows-credentials'
import { readAntigravityMacOSCredentialRevision } from './native-macos-credentials'
import {
  forcesAntigravityFileStore,
  readAntigravityCredentialFile
} from './native-file-credentials'
import { waitForAntigravityCredentialSwitchSettlement } from './native-file-credential-switch-wait'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  noteAgyDirectLoginChanged,
  observeAgyDirectLoginGrant,
  type DirectLoginChangeOptions
} from './agy-direct-login-revision'
import { lastAntigravityAgySignedOut, noteAgyLoginChanged } from './antigravity-chat-route'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { forgetAntigravityHostAcpChecks } from './antigravity-host-acp'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  AGY_UNIFIED_LOGIN_FILES,
  agyKeepsUnifiedLoginInFile,
  withAgyUnifiedLogin
} from './agy-unified-login'

const UNSETTLED_MS = 1000

export type AgyLoginStore = {
  dir: string
  file: string
  keychain: boolean
  /** Further files in `dir` that hold agy's login too (its unified token and session marker). */
  companions?: readonly string[]
}
export type AgyLoginStoreSnapshot = {
  contents: string
  /** Verified grant identity when readable and signed in, else `null`. */
  grantId: string | null
  /** Whether the store could be read cleanly (`false` for transient errors or invalid files). */
  readable: boolean
  uncertain: boolean
  /** True while a POSIX credential switch holds the token file aside past the settle wait. */
  pending?: boolean
}

/** Where agy keeps its login: its token file everywhere, and on macOS the login keychain, whose
 *  database is rewritten when agy stores a new login. The Linux keyring and Windows Credential
 *  Manager have no file to watch, so those hosts re-read on Refresh, a sign-in or a reopen. */
export function agyLoginHome(): string {
  return process.platform === 'win32'
    ? getAntigravityWindowsHome(process.env)
    : getAppEnvironment().getPath('home')
}

export function agyLoginStores(home: string): AgyLoginStore[] {
  const stores: AgyLoginStore[] = [
    {
      dir: join(home, '.gemini', 'antigravity-cli'),
      file: 'antigravity-oauth-token',
      keychain: false,
      companions: AGY_UNIFIED_LOGIN_FILES
    }
  ]
  // On an SSH or WSL host agy keeps its login in the file only.
  if (process.platform === 'darwin' && !forcesAntigravityFileStore(process.env)) {
    stores.push({
      dir: join(home, 'Library', 'Keychains'),
      file: 'login.keychain-db',
      keychain: true
    })
  }
  return stores
}

/** Stable grant identity for file-store credentials: stays unchanged across OAuth access-token
 *  refreshes (which keep the refresh token even when Go drops `id_token`), and changes on sign-in
 *  or account switch. Kept process-local only. */
function fileStoreGrantId(raw: string): string | null {
  try {
    const credential = parseAntigravityNativeCredential(raw)
    const identity = credential.refreshToken
      ? JSON.stringify([credential.authMethod, 'refresh', credential.refreshToken])
      : credential.identity?.subject
        ? JSON.stringify([credential.authMethod, 'subject', credential.identity.subject])
        : credential.contents
    return `file:${createHash('sha256').update(identity).digest('hex')}`
  } catch {
    return null
  }
}

/** Reads one watched store without ever raising a keychain access dialog:
 *  - macOS keychain: reads attributes only; `contents` tracks all attributes (for Settings expiry
 *    refreshes) while `grantId` uses item creation time (`cdat`), which stays stable across in-place
 *    OAuth token refreshes (`mdat`-only updates) and changes when agy recreates the item on sign-in.
 *  - Token file: uses `readAntigravityCredentialFile` (symlink, mode, and 64 KiB guards) and
 *    requires a valid parsed credential before producing a `grantId`. */
export async function readAgyLoginStoreSnapshot(
  store: AgyLoginStore,
  options?: { signal?: AbortSignal }
): Promise<AgyLoginStoreSnapshot> {
  if (store.keychain) {
    const revision = await readAntigravityMacOSCredentialRevision().catch(() => undefined)
    if (revision === undefined) {
      return { contents: 'unreadable', grantId: null, readable: false, uncertain: false }
    }
    if (revision === null) {
      return { contents: 'none', grantId: null, readable: true, uncertain: false }
    }
    if (!revision.createdAt) {
      return {
        contents: revision.fingerprint,
        grantId: null,
        readable: false,
        uncertain: !revision.settled && revision.stableFrom - Date.now() <= UNSETTLED_MS
      }
    }
    return {
      contents: revision.fingerprint,
      grantId: `keychain:${revision.createdAt}`,
      readable: true,
      // Only within agy's write second: an item whose time can't be read, or that is dated
      // ahead of this clock, would otherwise never settle.
      uncertain: !revision.settled && revision.stableFrom - Date.now() <= UNSETTLED_MS
    }
  }
  const legacy = await readTokenFileSnapshot(join(store.dir, store.file), options)
  // Only where agy keeps its login in files; elsewhere a unified token file is stale.
  return store.companions &&
    (await agyKeepsUnifiedLoginInFile(dirname(dirname(store.dir)), process.env))
    ? withAgyUnifiedLogin(store.dir, legacy, fileStoreGrantId)
    : legacy
}

async function readTokenFileSnapshot(
  path: string,
  options?: { signal?: AbortSignal }
): Promise<AgyLoginStoreSnapshot> {
  const readLive = async (): Promise<AgyLoginStoreSnapshot | null> => {
    const file = await stat(path).catch(() => null)
    if (!file) {
      return null
    }
    const contents = `${file.ino}:${file.size}:${file.mtimeMs}`
    let raw: string | null
    try {
      raw = await readAntigravityCredentialFile(path)
    } catch {
      return { contents: 'unreadable', grantId: null, readable: false, uncertain: false }
    }
    if (raw === null) {
      return null
    }
    const grantId = fileStoreGrantId(raw)
    return grantId === null
      ? { contents: 'unreadable', grantId: null, readable: false, uncertain: false }
      : { contents, grantId, readable: true, uncertain: false }
  }
  const initial = await readLive()
  if (initial || process.platform === 'win32') {
    return initial ?? { contents: 'none', grantId: null, readable: true, uncertain: false }
  }
  const settlement = await waitForAntigravityCredentialSwitchSettlement(path, options?.signal)
  if (settlement === 'aborted' || settlement === 'conflict') {
    return { contents: 'unreadable', grantId: null, readable: false, uncertain: false }
  }
  if (settlement === 'pending') {
    return {
      contents: 'unreadable',
      grantId: null,
      readable: false,
      uncertain: false,
      pending: true
    }
  }
  return (await readLive()) ?? { contents: 'none', grantId: null, readable: true, uncertain: false }
}

/** Resolves the effective store snapshot for direct-login attribution from `snapshots`: on macOS
 *  keychain hosts, the keychain takes precedence over the fallback token file whenever present or
 *  unreadable (matching `agyCredentialPresence`), so writes to an inactive fallback file never
 *  release holds. */
export function resolveEffectiveDirectLoginSnapshot(
  stores: readonly AgyLoginStore[],
  snapshots: ReadonlyMap<string, AgyLoginStoreSnapshot>
): AgyLoginStoreSnapshot | undefined {
  const keychainStore = stores.find((store) => store.keychain)
  if (keychainStore) {
    const keychain = snapshots.get(keychainStore.dir)
    // Wait until the expected keychain store has been read at least once rather than falling
    // through to an inactive fallback token file during partial initial attachment.
    if (!keychain) {
      return undefined
    }
    if (keychain.contents !== 'none') {
      return keychain
    }
  }
  const fileStore = stores.find((store) => !store.keychain)
  return fileStore ? snapshots.get(fileStore.dir) : undefined
}

/** Reads all host login stores once and returns their snapshots plus the effective store snapshot. */
export async function readEffectiveAgyDirectLogin(): Promise<{
  stores: AgyLoginStore[]
  snapshots: Map<string, AgyLoginStoreSnapshot>
  effective: AgyLoginStoreSnapshot | undefined
}> {
  let stores: AgyLoginStore[] = []
  try {
    stores = agyLoginStores(agyLoginHome())
  } catch {
    return { stores: [], snapshots: new Map(), effective: undefined }
  }
  const snapshots = new Map<string, AgyLoginStoreSnapshot>()
  await Promise.all(
    stores.map(async (store) => {
      snapshots.set(store.dir, await readAgyLoginStoreSnapshot(store))
    })
  )
  return {
    stores,
    snapshots,
    effective: resolveEffectiveDirectLoginSnapshot(stores, snapshots)
  }
}

/** Seeds (or reconciles) the process-local direct-login grant baseline when launching or attaching
 *  with no saved account selected, so switches that happened before the watcher attached or while
 *  a chat was closed are still observed. Never throws. */
export async function reconcileAgyDirectLoginFromDisk(
  options: DirectLoginChangeOptions = {}
): Promise<{
  changed: boolean
  readable: boolean
  grantId: string | null
  snapshots: Map<string, AgyLoginStoreSnapshot>
}> {
  try {
    const selected =
      AGY_HOST_SELECTION.current() ?? (await AGY_HOST_SELECTION.atLaunch().catch(() => ''))
    if (selected !== '') {
      return { changed: false, readable: false, grantId: null, snapshots: new Map() }
    }
    const { snapshots, effective } = await readEffectiveAgyDirectLogin()
    if (!effective || !effective.readable) {
      return { changed: false, readable: false, grantId: null, snapshots }
    }
    const changed = observeAgyDirectLoginGrant(effective.grantId, options, () =>
      invalidateDirectLoginCaches(effective.grantId !== null)
    )
    return { changed, readable: true, grantId: effective.grantId, snapshots }
  } catch {
    return { changed: false, readable: false, grantId: null, snapshots: new Map() }
  }
}

/** Reconciles direct-login state after Orca's own in-app `agy acp --login` completes (after any
 *  saved-account update). Skips when a saved account is selected, avoids double-bumping with the
 *  watcher, and falls back to a single bump on platforms without a readable host store (Windows
 *  Credential Manager, Linux desktop keyring). */
export async function reconcileInAppAgyDirectLogin(
  syncSnapshots?: (snapshots: ReadonlyMap<string, AgyLoginStoreSnapshot>) => void
): Promise<boolean> {
  try {
    const selected =
      AGY_HOST_SELECTION.current() ?? (await AGY_HOST_SELECTION.atLaunch().catch(() => ''))
    if (selected !== '') {
      return false
    }
    const { snapshots, effective } = await readEffectiveAgyDirectLogin()
    if (snapshots.size > 0) {
      syncSnapshots?.(snapshots)
    }
    if (effective?.readable && effective.grantId !== null) {
      // Force one bump even if the store's prompt-free attribute stayed unchanged (e.g. macOS
      // Keychain `add-generic-password -U` in-place update preserving `cdat`), while recording the
      // baseline so a subsequent watcher read does not double-bump.
      return observeAgyDirectLoginGrant(effective.grantId, {
        skipIdleRestart: true,
        force: true
      })
    }
    // Windows Credential Manager / Linux desktop keyring have no readable watched store; the user
    // just completed an explicit in-app sign-in with no saved account selected.
    noteAgyDirectLoginChanged({ skipIdleRestart: true })
    return true
  } catch {
    return false
  }
}

function invalidateDirectLoginCaches(hasCredential: boolean): void {
  noteAgyLoginChanged()
  forgetAntigravityHostAcpChecks()
  agentModelCatalogStore.expireAgent('antigravity')
  const currentSignIn = antigravityChatSignIn.get().value
  if (hasCredential) {
    agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
    antigravityChatSignIn.set({
      ...currentSignIn,
      auth: currentSignIn.auth === 'signedOut' ? 'unknown' : currentSignIn.auth
    })
    return
  }
  antigravityChatSignIn.set({
    ...currentSignIn,
    auth: currentSignIn.auth === 'signedIn' ? 'unknown' : currentSignIn.auth,
    invalidation: (currentSignIn.invalidation ?? 0) + 1
  })
}

/** Refreshes cached Antigravity sign-in, model catalog, and direct-login state after a store change. */
export async function publishAgyLoginStoreChange(
  effective: AgyLoginStoreSnapshot | undefined,
  isCurrent: () => boolean,
  options?: { notifySignedOut?: boolean }
): Promise<boolean> {
  const wasSignedOut = lastAntigravityAgySignedOut()
  let directLoginChanged = false
  if (effective?.readable) {
    const selected =
      AGY_HOST_SELECTION.current() ?? (await AGY_HOST_SELECTION.atLaunch().catch(() => ''))
    if (!isCurrent()) {
      return false
    }
    if (selected === '') {
      directLoginChanged = observeAgyDirectLoginGrant(effective.grantId, {}, () =>
        invalidateDirectLoginCaches(effective.grantId !== null)
      )
    }
  }
  const hasStoredCredential =
    effective !== undefined && effective.contents !== 'none' && effective.contents !== 'unreadable'
  if (
    !directLoginChanged &&
    wasSignedOut &&
    options?.notifySignedOut !== false &&
    hasStoredCredential
  ) {
    noteAgyLoginChanged()
    forgetAntigravityHostAcpChecks()
    agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
    const currentSignIn = antigravityChatSignIn.get().value
    if (currentSignIn.auth === 'signedOut') {
      antigravityChatSignIn.set({ ...currentSignIn, auth: 'unknown' })
    }
  }
  return true
}
