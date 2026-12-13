import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { getAntigravityWindowsHome } from './native-windows-credentials'
import {
  macosCredentialTargetForSlot,
  readAntigravityMacOSCredentialRevision
} from './native-macos-credentials'
import {
  antigravityUsesFileStoreAsync,
  forcesAntigravityFileStore,
  readAntigravityCredentialFile
} from './native-file-credentials'
import { waitForAntigravityCredentialSwitchSettlement } from './native-file-credential-switch-wait'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import {
  ANTIGRAVITY_LOGIN_FILES,
  antigravityTokenFileForSlot,
  resolveActiveAntigravitySlot
} from './native-credential-slot'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import { maskAgyKeyringSlotFile } from './agy-unified-flag-watch'
import {
  noteAgyDirectLoginChanged,
  noteAgyDirectLoginSignedOut,
  observeAgyDirectLoginGrant,
  type DirectLoginChangeOptions
} from './agy-direct-login-revision'
import { lastAntigravityAgySignedOut, noteAgyLoginChanged } from './antigravity-chat-route'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { forgetAntigravityHostAcpChecks } from './antigravity-host-acp'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'

const UNSETTLED_MS = 1000

export type AgyLoginStore = {
  dir: string
  files: readonly string[]
  keychain: boolean
  home: string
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
const loggedOut = (contents: string, readable: boolean): AgyLoginStoreSnapshot =>
  Object.freeze({ contents, grantId: null, readable, uncertain: false })
const UNREADABLE = loggedOut('unreadable', false)
const NO_LOGIN = loggedOut('none', true)

/** Where agy keeps its login: its token files (and their unified session flag) everywhere, and on
 *  macOS the login keychain, whose database is rewritten when agy stores a new login. The Linux
 *  keyring and Windows Credential Manager have no file to watch, so those hosts re-read on Refresh,
 *  a sign-in, a reopen, or a move of the desktop unified session flag. */
export function agyLoginHome(): string {
  return process.platform === 'win32'
    ? getAntigravityWindowsHome(process.env)
    : getAppEnvironment().getPath('home')
}

export function agyLoginStores(home: string): AgyLoginStore[] {
  const stores: AgyLoginStore[] = [
    {
      dir: join(home, '.gemini', 'antigravity-cli'),
      files: ANTIGRAVITY_LOGIN_FILES,
      keychain: false,
      home
    }
  ]
  // On an SSH or WSL host agy keeps its login in the file only.
  if (process.platform === 'darwin' && !forcesAntigravityFileStore(process.env)) {
    stores.push({
      dir: join(home, 'Library', 'Keychains'),
      files: ['login.keychain-db'],
      keychain: true,
      home
    })
  }
  return stores
}

/** Whether agy keeps off the keyring here, which puts its unified session flag beside its token
 *  files instead of in `~/.gemini`. */
export const agyKeyringBypassed = (): Promise<boolean> => antigravityUsesFileStoreAsync(process.env)

/** Stable grant identity for file-store credentials: stays unchanged across OAuth access-token
 *  refreshes (which keep the refresh token even when Go drops `id_token`), and changes on sign-in
 *  or account switch. Kept process-local only. */
function fileStoreGrantId(raw: string, slot: string): string | null {
  try {
    const credential = parseAntigravityNativeCredential(raw)
    const identity = credential.refreshToken
      ? JSON.stringify([credential.authMethod, 'refresh', credential.refreshToken])
      : credential.identity?.subject
        ? JSON.stringify([credential.authMethod, 'subject', credential.identity.subject])
        : credential.contents
    return `file:${slot}:${createHash('sha256').update(identity).digest('hex')}`
  } catch {
    return null
  }
}

/** Reads the slot agy's unified session flag selects in one watched store without ever raising a
 *  keychain access dialog. A readable login is keyed by its slot; `none` and `unreadable` are not.
 *  - macOS keychain: reads attributes only; `contents` tracks all attributes (for Settings expiry
 *    refreshes) while `grantId` uses item creation time (`cdat`), which stays stable across in-place
 *    OAuth token refreshes (`mdat`-only updates) and changes when agy recreates the item on sign-in.
 *  - Token file: uses `readAntigravityCredentialFile` (symlink, mode, and 64 KiB guards) and
 *    requires a valid parsed credential before producing a `grantId`. */
export async function readAgyLoginStoreSnapshot(
  store: AgyLoginStore,
  options?: { signal?: AbortSignal }
): Promise<AgyLoginStoreSnapshot> {
  const slot = await resolveActiveAntigravitySlot({
    userHome: store.home,
    keyringBypassed: await agyKeyringBypassed()
  })
  if (slot === 'unreadable') {
    return UNREADABLE
  }
  if (store.keychain) {
    const revision = await readAntigravityMacOSCredentialRevision(
      macosCredentialTargetForSlot(slot)
    ).catch(() => undefined)
    if (!revision) {
      return revision === null ? NO_LOGIN : UNREADABLE
    }
    return {
      contents: `${slot}:${revision.fingerprint}`,
      grantId: revision.createdAt ? `keychain:${revision.createdAt}` : null,
      readable: Boolean(revision.createdAt),
      // Only within agy's write second: an item whose time can't be read, or that is dated
      // ahead of this clock, would otherwise never settle.
      uncertain: !revision.settled && revision.stableFrom - Date.now() <= UNSETTLED_MS
    }
  }
  const path = join(store.dir, antigravityTokenFileForSlot(slot))
  const readLive = async (): Promise<AgyLoginStoreSnapshot | null> => {
    const file = await stat(path).catch(() => null)
    if (!file) {
      return null
    }
    const contents = `${slot}:${file.ino}:${file.size}:${file.mtimeMs}`
    let raw: string | null
    try {
      raw = await readAntigravityCredentialFile(path)
    } catch {
      return UNREADABLE
    }
    if (raw === null) {
      return null
    }
    const grantId = fileStoreGrantId(raw, slot)
    return grantId === null ? UNREADABLE : { contents, grantId, readable: true, uncertain: false }
  }
  const initial = await readLive()
  if (initial || process.platform === 'win32') {
    return initial ?? NO_LOGIN
  }
  const settlement = await waitForAntigravityCredentialSwitchSettlement(path, options?.signal)
  if (settlement === 'aborted' || settlement === 'conflict') {
    return UNREADABLE
  }
  if (settlement === 'pending') {
    return { ...UNREADABLE, pending: true }
  }
  return (await readLive()) ?? NO_LOGIN
}

/** Resolves the effective store snapshot for direct-login attribution from `snapshots`: on macOS
 *  keychain hosts, the keychain takes precedence over the fallback token file whenever present or
 *  unreadable (matching `agyCredentialPresence`), so writes to an inactive fallback file never
 *  release holds; nor does a fallback file behind a desktop keyring item the flag watch found holding
 *  a login or couldn't read. */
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
  return maskAgyKeyringSlotFile(fileStore && snapshots.get(fileStore.dir))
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

/** Reconciles direct-login state after Orca's own in-app `agy login` completes (after any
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

/** What the slot a moved desktop flag selects holds: `disk` when the watched stores show it,
 *  else the keyring item's own `present`, `absent` or `unreadable`. */
export type AgyFlagSlotLogin = 'disk' | 'present' | 'absent' | 'unreadable'

/** Refreshes cached Antigravity sign-in, model catalog, and direct-login state after a store change. */
export async function publishAgyLoginStoreChange(
  effective: AgyLoginStoreSnapshot | undefined,
  isCurrent: () => boolean,
  options?: { notifySignedOut?: boolean; slotLogin?: AgyFlagSlotLogin }
): Promise<boolean> {
  const wasSignedOut = lastAntigravityAgySignedOut()
  const slotLogin = options?.slotLogin
  let directLoginChanged = false
  if (slotLogin !== 'unreadable' && (effective?.readable || slotLogin === 'present')) {
    const selected =
      AGY_HOST_SELECTION.current() ?? (await AGY_HOST_SELECTION.atLaunch().catch(() => ''))
    if (!isCurrent()) {
      return false
    }
    const grantId = effective?.grantId ?? null
    if (selected === '' && slotLogin === 'absent') {
      noteAgyDirectLoginSignedOut(() => invalidateDirectLoginCaches(false))
    } else if (selected === '') {
      // A keyring login no store shows counts once, with no grant, as later reads see none either.
      const force = slotLogin === 'present'
      directLoginChanged = observeAgyDirectLoginGrant(grantId, { force }, () =>
        invalidateDirectLoginCaches(force || grantId !== null)
      )
    }
  }
  const hasStoredCredential =
    effective !== undefined && effective.contents !== 'none' && effective.contents !== 'unreadable'
  if (
    !directLoginChanged &&
    wasSignedOut &&
    options?.notifySignedOut !== false &&
    slotLogin !== 'unreadable' &&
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
