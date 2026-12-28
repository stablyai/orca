import { join } from 'node:path'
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
  /** Answers `unreadable` rather than a token file agy may not be using: its keyring holds a login,
   *  or can't be read without secret-tool. */
  requireConfirmedFileLogin?: boolean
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
  if (unifiedMissing && !input.requireConfirmedFileLogin) {
    return { slot: 'legacy', needsFlag: false }
  }
  const keyringState =
    (await readAntigravityKeyringFallback(userHome, appDataDir)) === 'active'
      ? 'unavailable'
      : await readAntigravityLinuxCredential({ slot: 'legacy', signal: input.signal }).then(
          (cred) => (cred === null ? 'unavailable' : 'present'),
          (error: unknown) => (isLinuxSecretToolMissingError(error) ? 'unconfirmed' : 'unreadable')
        )
  if (keyringState === 'unreadable') {
    return { slot: 'unreadable', needsFlag: false }
  }
  if (keyringState === 'present') {
    return { slot: input.requireConfirmedFileLogin ? 'unreadable' : 'legacy', needsFlag: false }
  }
  if (keyringState === 'unconfirmed' && input.requireConfirmedFileLogin) {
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
