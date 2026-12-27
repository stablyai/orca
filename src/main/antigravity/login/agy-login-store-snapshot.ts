import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getAntigravityWindowsHome } from '../credentials/native-windows-credentials'
import {
  macosCredentialTargetForSlot,
  readAntigravityMacOSCredentialRevision
} from '../credentials/native-macos-credentials'
import {
  antigravityUsesFileStoreAsync,
  forcesAntigravityFileStore,
  readAntigravityCredentialFile
} from '../credentials/native-file-credentials'
import { waitForAntigravityCredentialSwitchSettlement } from '../credentials/native-file-credential-switch-wait'
import { parseAntigravityNativeCredential } from '../credentials/native-credential-codec'
import {
  ANTIGRAVITY_LOGIN_FILES,
  antigravityTokenFileForSlot,
  resolveActiveAntigravitySlot,
  type AntigravityCredentialSlot
} from '../credentials/native-credential-slot'
import { AGY_HOST_SELECTION } from '../accounts/agy-account-selection'
import { maskAgyKeyringSlotFile } from '../credentials/agy-unified-flag-watch'
import {
  noteAgyDirectLoginSignedOut,
  observeAgyDirectLoginGrant,
  type DirectLoginChangeOptions
} from './agy-direct-login-revision'
import { resolveAgyCopySlot } from './agy-login-copy-slot'
import { lastAntigravityAgySignedOut, noteAgyLoginChanged } from '../chat/antigravity-chat-route'
import { antigravityChatSignIn } from '../chat/antigravity-chat-account'
import { forgetAntigravityHostAcpChecks } from '../acp/antigravity-host-acp'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'

const UNSETTLED_MS = 1000

export type AgyLoginStore = {
  dir: string
  files: readonly string[]
  keychain: boolean
  home: string
}
export type AgyLoginStoreSnapshot = {
  contents: string
  grantId: string | null
  readable: boolean
  uncertain: boolean
  pending?: boolean
  slot?: AntigravityCredentialSlot
}
const loggedOut = (contents: string, readable: boolean, slot?: AntigravityCredentialSlot) =>
  Object.freeze<AgyLoginStoreSnapshot>({
    contents,
    grantId: null,
    readable,
    uncertain: false,
    ...(slot ? { slot } : {})
  })
const UNREADABLE = loggedOut('unreadable', false)
const NO_LOGIN: Record<AntigravityCredentialSlot, AgyLoginStoreSnapshot> = {
  legacy: loggedOut('none', true, 'legacy'),
  unified: loggedOut('none', true, 'unified')
}
const currentSelectedAccount = async (): Promise<string> =>
  AGY_HOST_SELECTION.current() ?? (await AGY_HOST_SELECTION.atLaunch().catch(() => ''))

/** Where agy keeps its login: its token files (and their unified session flag) everywhere, and on
 *  macOS the login keychain, whose database is rewritten when agy stores a new login. The Linux
 *  keyring and Windows Credential Manager have no file to watch, so those hosts re-read on Refresh,
 *  a sign-in, a reopen, or a move of the desktop unified session flag. */
export const agyLoginHome = (): string =>
  process.platform === 'win32'
    ? getAntigravityWindowsHome(process.env)
    : getAppEnvironment().getPath('home')

export function agyLoginStores(home: string): AgyLoginStore[] {
  const file: AgyLoginStore = {
    dir: join(home, '.gemini', 'antigravity-cli'),
    files: ANTIGRAVITY_LOGIN_FILES,
    keychain: false,
    home
  }
  // Under SSH_* the keychain's lock state picks the store, so both are watched.
  return process.platform === 'darwin' && !forcesAntigravityFileStore(process.env)
    ? [
        file,
        {
          dir: join(home, 'Library', 'Keychains'),
          files: ['login.keychain-db'],
          keychain: true,
          home
        }
      ]
    : [file]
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
 *    refreshes) while `grantId` uses slot + item creation time (`cdat`), which stays stable across
 *    in-place OAuth token refreshes (`mdat`-only updates) and changes on sign-in or slot switches.
 *  - Token file: uses `readAntigravityCredentialFile` (symlink, mode, and 64 KiB guards) and
 *    requires a valid parsed credential before producing a `grantId`. */
export async function readAgyLoginStoreSnapshot(
  store: AgyLoginStore,
  options?: { signal?: AbortSignal }
): Promise<AgyLoginStoreSnapshot> {
  const keyringBypassed = await agyKeyringBypassed()
  const slot = store.keychain
    ? await resolveActiveAntigravitySlot({ userHome: store.home, keyringBypassed })
    : (await resolveAgyCopySlot({ userHome: store.home, keyringBypassed, env: process.env })).slot
  if (slot === 'unreadable') {
    return UNREADABLE
  }
  if (store.keychain) {
    const revision = keyringBypassed
      ? null
      : await readAntigravityMacOSCredentialRevision(
          macosCredentialTargetForSlot(slot),
          options?.signal
        ).catch(() => undefined)
    if (!revision) {
      return revision === null ? NO_LOGIN[slot] : UNREADABLE
    }
    return {
      contents: `${slot}:${revision.fingerprint}`,
      grantId: revision.createdAt ? `keychain:${revision.createdAt}` : null,
      readable: Boolean(revision.createdAt),
      // Only within agy's write second: an item whose time can't be read, or that is dated
      // ahead of this clock, would otherwise never settle.
      uncertain: !revision.settled && revision.stableFrom - Date.now() <= UNSETTLED_MS,
      slot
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
    return grantId === null
      ? UNREADABLE
      : { contents, grantId, readable: true, uncertain: false, slot }
  }
  const initial = await readLive()
  if (initial || process.platform === 'win32') {
    return initial ?? NO_LOGIN[slot]
  }
  const settlement = await waitForAntigravityCredentialSwitchSettlement(path, options?.signal)
  if (settlement === 'aborted' || settlement === 'conflict') {
    return UNREADABLE
  }
  if (settlement === 'pending') {
    return { ...UNREADABLE, pending: true }
  }
  return (await readLive()) ?? NO_LOGIN[slot]
}

/** Resolves the effective store snapshot for direct-login attribution from `snapshots`: on macOS
 *  keychain hosts, the keychain takes precedence over the fallback token file whenever present or
 *  unreadable (matching `agyCredentialPresence`), so writes to an inactive fallback file never
 *  release holds; nor does a fallback file behind a desktop keyring item the flag watch found
 *  holding a login or couldn't read. */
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
export async function readEffectiveAgyDirectLogin() {
  let stores: AgyLoginStore[] = []
  try {
    stores = agyLoginStores(agyLoginHome())
  } catch {
    return { stores, snapshots: new Map<string, AgyLoginStoreSnapshot>(), effective: undefined }
  }
  const snapshots = new Map<string, AgyLoginStoreSnapshot>()
  await Promise.all(
    stores.map(async (s) => snapshots.set(s.dir, await readAgyLoginStoreSnapshot(s)))
  )
  return { stores, snapshots, effective: resolveEffectiveDirectLoginSnapshot(stores, snapshots) }
}

/** Seeds (or reconciles) the process-local direct-login grant baseline when launching or attaching
 *  with no saved account selected, so switches that happened before the watcher attached or while
 *  a chat was closed are still observed. Never throws. */
export async function reconcileAgyDirectLoginFromDisk(options: DirectLoginChangeOptions = {}) {
  const unchanged = (
    snapshots = new Map<string, AgyLoginStoreSnapshot>()
  ): {
    changed: boolean
    readable: boolean
    grantId: string | null
    snapshots: Map<string, AgyLoginStoreSnapshot>
  } => ({ changed: false, readable: false, grantId: null, snapshots })
  try {
    if ((await currentSelectedAccount()) !== '') {
      return unchanged()
    }
    const { snapshots, effective } = await readEffectiveAgyDirectLogin()
    if (!effective?.readable) {
      return unchanged(snapshots)
    }
    const changed = observeAgyDirectLoginGrant(effective.grantId, options, () =>
      invalidateDirectLoginCaches(effective.grantId !== null)
    )
    return { changed, readable: true, grantId: effective.grantId, snapshots }
  } catch {
    return unchanged()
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
    if ((await currentSelectedAccount()) !== '') {
      return false
    }
    const { snapshots, effective } = await readEffectiveAgyDirectLogin()
    if (snapshots.size > 0) {
      syncSnapshots?.(snapshots)
    }
    // Force one bump (handling macOS `-U` in-place updates and keyring stores with no watched file)
    // and record the grant baseline (or null for keyring stores so switching back to a file counts).
    const grantId = effective?.readable ? effective.grantId : null
    return observeAgyDirectLoginGrant(grantId, { skipIdleRestart: true, force: true })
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
  if (effective?.readable || slotLogin === 'present' || slotLogin === 'unreadable') {
    const selected = await currentSelectedAccount()
    if (!isCurrent()) {
      return false
    }
    const grantId = slotLogin === 'present' ? null : (effective?.grantId ?? null)
    if (selected === '' && (slotLogin === 'absent' || slotLogin === 'unreadable')) {
      // Retire the previous slot's pooled servers without bumping the quota-release login revision;
      // only a confirmed sign-out (`absent`) clears signed-in/catalog caches.
      noteAgyDirectLoginSignedOut(
        slotLogin === 'absent' ? () => invalidateDirectLoginCaches(false) : undefined
      )
    } else if (selected === '') {
      // A keyring login no store shows counts once, with no grant, as later reads see none either.
      const force = slotLogin === 'present'
      directLoginChanged = observeAgyDirectLoginGrant(grantId, { force }, () =>
        invalidateDirectLoginCaches(force || grantId !== null)
      )
    }
  }
  const hasStoredCredential =
    slotLogin === 'present' ||
    (effective !== undefined &&
      effective.contents !== 'none' &&
      effective.contents !== 'unreadable')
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
    const current = antigravityChatSignIn.get().value
    if (current.auth === 'signedOut') {
      antigravityChatSignIn.set({ ...current, auth: 'unknown' })
    }
  }
  return true
}
