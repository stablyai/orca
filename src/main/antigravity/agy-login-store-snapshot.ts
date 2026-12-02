import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { getAntigravityWindowsHome } from './native-windows-credentials'
import { readAntigravityMacOSCredentialRevision } from './native-macos-credentials'
import { forcesAntigravityFileStore } from './native-file-credentials'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import { noteAgyDirectLoginChanged } from './agy-direct-login-revision'
import { lastAntigravityAgySignedOut, noteAgyLoginChanged } from './antigravity-chat-route'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { forgetAntigravityHostAcpChecks } from './antigravity-host-acp'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'

const UNSETTLED_MS = 1000

export type AgyLoginStore = { dir: string; file: string; keychain: boolean }
export type AgyLoginStoreSnapshot = {
  contents: string
  grantId: string | null
  uncertain: boolean
  notifiedDirectChange?: boolean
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
  const stores = [
    {
      dir: join(home, '.gemini', 'antigravity-cli'),
      file: 'antigravity-oauth-token',
      keychain: false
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
 *  or account switch. */
function fileStoreGrantId(raw: string): string {
  try {
    const credential = parseAntigravityNativeCredential(raw)
    const identity = credential.refreshToken
      ? JSON.stringify([credential.authMethod, 'refresh', credential.refreshToken])
      : credential.identity?.subject
        ? JSON.stringify([credential.authMethod, 'subject', credential.identity.subject])
        : credential.contents
    return createHash('sha256').update(identity).digest('hex')
  } catch {
    return createHash('sha256').update(raw).digest('hex')
  }
}

/** The login keychain holds every app's passwords, so only agy's item, read by its attributes
 *  (no access dialog), says whether agy's login changed. `uncertain`: agy wrote it within the
 *  last second, when another write would keep the same attributes, so the read counts as a change. */
export async function readAgyLoginStoreSnapshot(
  store: AgyLoginStore
): Promise<AgyLoginStoreSnapshot> {
  if (store.keychain) {
    const revision = await readAntigravityMacOSCredentialRevision().catch(() => undefined)
    return revision === undefined
      ? { contents: 'unreadable', grantId: null, uncertain: false }
      : revision === null
        ? { contents: 'none', grantId: null, uncertain: false }
        : {
            contents: revision.fingerprint,
            grantId: revision.fingerprint,
            // Only within agy's write second: an item whose time can't be read, or that is dated
            // ahead of this clock, would otherwise never settle.
            uncertain: !revision.settled && revision.stableFrom - Date.now() <= UNSETTLED_MS
          }
  }
  const path = join(store.dir, store.file)
  const file = await stat(path).catch(() => null)
  if (!file) {
    return { contents: 'none', grantId: null, uncertain: false }
  }
  const contents = `${file.ino}:${file.size}:${file.mtimeMs}`
  const raw = await readFile(path, 'utf8').catch(() => null)
  return {
    contents,
    grantId: raw === null ? contents : fileStoreGrantId(raw),
    uncertain: false
  }
}

/** Only a present credential whose grant/revision changed counts as a new signed-in login;
 *  sign-out (`none`), unreadable states, and the settle re-read after an already-notified
 *  write never falsely release usage-limit holds. */
export function isSignedInAgyLoginChange(
  last: AgyLoginStoreSnapshot | undefined,
  next: AgyLoginStoreSnapshot
): boolean {
  return (
    next.grantId !== null &&
    last !== undefined &&
    last.contents !== 'unreadable' &&
    (next.grantId !== last.grantId ||
      next.uncertain ||
      (last.uncertain && !last.notifiedDirectChange))
  )
}

/** Refreshes cached Antigravity sign-in, model catalog, and direct-login state after a store change. */
export async function publishAgyLoginStoreChange(
  signedInLoginChanged: boolean,
  isCurrent: () => boolean
): Promise<boolean> {
  const wasSignedOut = lastAntigravityAgySignedOut()
  let directLoginChanged = false
  if (signedInLoginChanged) {
    const selected =
      AGY_HOST_SELECTION.current() ?? (await AGY_HOST_SELECTION.atLaunch().catch(() => ''))
    if (!isCurrent()) {
      return false
    }
    directLoginChanged = selected === ''
  }
  if (wasSignedOut || directLoginChanged) {
    noteAgyLoginChanged()
    forgetAntigravityHostAcpChecks()
    if (directLoginChanged) {
      agentModelCatalogStore.expireAgent('antigravity')
    }
    agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
    const currentSignIn = antigravityChatSignIn.get().value
    if (currentSignIn.auth === 'signedOut') {
      antigravityChatSignIn.set({ ...currentSignIn, auth: 'unknown' })
    } else if (directLoginChanged) {
      antigravityChatSignIn.set({ ...currentSignIn })
    }
    if (directLoginChanged) {
      noteAgyDirectLoginChanged()
    }
  }
  return true
}
