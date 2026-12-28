import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import { captureRestartAccount } from '../accounts/agy-restart-selection'
import {
  antigravityTokenFileForSlot,
  probeLinuxAppDataUnifiedFlag,
  resolveActiveAntigravitySlot,
  type AntigravityActiveSlot
} from '../credentials/native-credential-slot'
import { hasCrossProcessAntigravityCredentialSwitch } from '../credentials/native-file-credential-switch-wait'
import { readAntigravityLinuxCredential } from '../credentials/native-linux-credentials'
import {
  isLinuxSecretToolMissingError,
  probeFilePresence,
  readAntigravityKeyringFallback
} from '../credentials/native-linux-file-fallback'

type KeyringState = 'unavailable' | 'present' | 'unconfirmed' | 'unreadable'
type LaunchRead = { home: string; unchanged: () => boolean; state: Promise<KeyringState> }
type LaunchScope = { read?: LaunchRead | null }
const launch = new AsyncLocalStorage<LaunchScope>()

export function withAgyLaunchKeyring<T>(start: () => Promise<T>): Promise<T> {
  const scope: LaunchScope = {}
  return launch.run(scope, start).finally(() => {
    // Long-lived child callbacks inherit the scope, too.
    scope.read = null
  })
}

function readKeyring(home: string, signal?: AbortSignal): Promise<KeyringState> {
  const scope = signal ? undefined : launch.getStore()
  if (scope?.read?.home === home && scope.read.unchanged()) {
    return scope.read.state
  }
  const state: Promise<KeyringState> = readAntigravityLinuxCredential({
    slot: 'legacy',
    signal
  }).then(
    (cred) => (cred === null ? 'unavailable' : 'present'),
    (error: unknown) => (isLinuxSecretToolMissingError(error) ? 'unconfirmed' : 'unreadable')
  )
  if (scope && scope.read !== null) {
    const { unchanged } = captureRestartAccount()
    scope.read = unchanged() ? { home, unchanged, state } : undefined
  }
  return state
}

const REWRITE_ATTEMPTS = 10
const REWRITE_PAUSE_MS = 15

/** False once an existing token file stays empty: agy truncates it before writing a refreshed login. */
async function tokenFileSettlesWithContent(path: string): Promise<boolean> {
  for (let attempt = 0; attempt < REWRITE_ATTEMPTS; attempt++) {
    if ((await probeFilePresence(path, true)) !== 'absent') {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, REWRITE_PAUSE_MS))
  }
  return (await probeFilePresence(path, true)) !== 'absent'
}

/** Resolves the login slot (and whether a copied app-data folder needs the unified session flag)
 *  for a chat's login copy, matching `readLinuxFallbackCredential` on non-bypassed Linux hosts. */
export async function resolveAgyCopySlot(input: {
  userHome: string
  appDataDir?: string
  keyringBypassed: boolean
  env: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  signal?: AbortSignal
  purpose?: 'snapshot' | 'discovery'
}): Promise<{ slot: AntigravityActiveSlot; needsFlag: boolean }> {
  const { userHome, keyringBypassed, env } = input
  const platform = input.platform ?? process.platform
  const appDataDir = input.appDataDir ?? join(userHome, '.gemini', 'antigravity-cli')
  const base = await resolveActiveAntigravitySlot({
    userHome,
    appDataDir,
    keyringBypassed,
    env,
    platform
  })
  if (base !== 'legacy' || platform !== 'linux' || keyringBypassed) {
    return { slot: base, needsFlag: base === 'unified' && keyringBypassed }
  }
  const appFlag = await probeLinuxAppDataUnifiedFlag({ userHome, appDataDir, env, platform })
  if (appFlag === 'unreadable') {
    return { slot: 'unreadable', needsFlag: false }
  }
  if (appFlag !== 'present') {
    return { slot: 'legacy', needsFlag: false }
  }
  const unifiedPath = join(appDataDir, antigravityTokenFileForSlot('unified'))
  const unifiedPresence = await probeFilePresence(unifiedPath)
  const unifiedMissing =
    unifiedPresence === 'absent' && !(await hasCrossProcessAntigravityCredentialSwitch(unifiedPath))
  if (unifiedMissing && input.purpose !== 'snapshot') {
    return { slot: 'legacy', needsFlag: false }
  }
  const keyringState =
    (await readAntigravityKeyringFallback(userHome, appDataDir)) === 'active'
      ? 'unavailable'
      : await readKeyring(userHome, input.signal)
  if (keyringState === 'unreadable') {
    return { slot: 'unreadable', needsFlag: false }
  }
  if (keyringState === 'present') {
    return { slot: input.purpose === 'snapshot' ? 'unreadable' : 'legacy', needsFlag: false }
  }
  if (keyringState === 'unconfirmed' && input.purpose) {
    return { slot: 'unreadable', needsFlag: false }
  }
  if (unifiedMissing) {
    return { slot: 'legacy', needsFlag: false }
  }
  if (unifiedPresence === 'unreadable') {
    return { slot: 'unreadable', needsFlag: false }
  }
  // An empty unified token is no login, so a usable legacy one serves, as it does for reads.
  if (
    unifiedPresence === 'present' &&
    (await probeFilePresence(join(appDataDir, antigravityTokenFileForSlot('legacy')), true)) ===
      'present' &&
    !(await tokenFileSettlesWithContent(unifiedPath)) &&
    !(await hasCrossProcessAntigravityCredentialSwitch(unifiedPath))
  ) {
    return { slot: 'legacy', needsFlag: false }
  }
  return { slot: 'unified', needsFlag: true }
}
