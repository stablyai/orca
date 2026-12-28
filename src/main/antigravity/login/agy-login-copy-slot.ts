import { join } from 'node:path'
import { envSelectsAgyAdcAuth, envValue } from '../chat/antigravity-chat-credential'
import { antigravityUserHome } from '../chat/antigravity-chat-user-skills'
import {
  antigravityTokenFileForSlot,
  applyAntigravitySlotUnifiedLoginToEnv,
  probeLinuxAppDataUnifiedFlag,
  resolveActiveAntigravitySlot,
  type AntigravityActiveSlot
} from '../credentials/native-credential-slot'
import { antigravityUsesFileStoreAsync } from '../credentials/native-file-credentials'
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
  if (
    unifiedPresence === 'absent' &&
    !(await hasCrossProcessAntigravityCredentialSwitch(unifiedPath))
  ) {
    return { slot: 'legacy', needsFlag: false }
  }
  const keyringState =
    (await readAntigravityKeyringFallback(userHome)) === 'active'
      ? 'unavailable'
      : await readAntigravityLinuxCredential({ slot: 'legacy' }).then(
          (cred) => (cred === null ? 'unavailable' : 'present'),
          (error: unknown) => (isLinuxSecretToolMissingError(error) ? 'unavailable' : 'unreadable')
        )
  if (keyringState === 'unreadable') {
    return { slot: 'unreadable', needsFlag: false }
  }
  if (keyringState === 'present') {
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

function resolveUnifiedSlotUserHome(
  effectiveEnv: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform
): string {
  if (platform === 'win32') {
    const profile = envValue(effectiveEnv, 'USERPROFILE', platform)
    if (profile?.trim()) {
      return profile
    }
    const drive = envValue(effectiveEnv, 'HOMEDRIVE', platform)
    const path = envValue(effectiveEnv, 'HOMEPATH', platform)
    if (drive?.trim() && path?.trim()) {
      return `${drive}${path}`
    }
    return antigravityUserHome({}, platform)
  }
  const home = envValue(effectiveEnv, 'HOME', platform)
  return home?.trim() ? home : antigravityUserHome({}, platform)
}

/** Sets `AGY_UNIFIED_LOGIN=1` on `targetEnvs` when the launch's effective env resolves to a unified slot. */
export async function applyActiveAntigravityUnifiedLoginEnv(
  targetEnvs: readonly (NodeJS.ProcessEnv | undefined)[],
  effectiveEnv: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  if (
    envSelectsAgyAdcAuth(effectiveEnv, platform) ||
    envValue(effectiveEnv, 'AGY_UNIFIED_LOGIN', platform)?.trim()
  ) {
    return false
  }
  const userHome = resolveUnifiedSlotUserHome(effectiveEnv, platform)
  const keyringBypassed = await antigravityUsesFileStoreAsync(effectiveEnv, platform)
  const { slot } = await resolveAgyCopySlot({
    userHome,
    keyringBypassed,
    env: effectiveEnv,
    platform
  })
  if (slot !== 'unified') {
    return false
  }
  let applied = false
  for (const target of targetEnvs) {
    if (target && applyAntigravitySlotUnifiedLoginToEnv(target, effectiveEnv, slot, platform)) {
      applied = true
    }
  }
  return applied
}
