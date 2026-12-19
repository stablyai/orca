import { AcpListingRefused } from '../../acp/discovery/acp-listing-refused'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { scrubAgyOrcaHomeEnvironment } from '../antigravity-agy-orca-home-environment'
import { antigravityUserHome } from '../antigravity-chat-user-skills'
import { readAntigravityAppSettings } from '../antigravity-cli-settings'
import { shareAntigravityInstallationId } from '../antigravity-installation-id'
import { agySessionModelDiscovery } from '../agy-session-model-discovery'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { ANTIGRAVITY_AGY_CHAT_HOME_FOLDER } from '../antigravity-agy-orca-home'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from '../antigravity-chat-home'
import {
  findAntigravitySlotForConversation,
  hasCommittedAntigravityConversationDb
} from '../antigravity-session-slot-lookup'
import {
  ANTIGRAVITY_LOGIN_FILES,
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  writeUnifiedSessionFlag
} from '../native-credential-slot'
import { profileCredential } from './antigravity-profile-credential'
import {
  ANTIGRAVITY_PROFILES_DIR_NAME,
  antigravityProfileAppDataDir,
  isValidAntigravityAccountId,
  profileDirectoryIdentity,
  requireAntigravityProfile
} from './antigravity-profile-paths'

export function isProfilePath(path: string) {
  return (
    isAbsolute(path) &&
    basename(dirname(path)) === ANTIGRAVITY_PROFILES_DIR_NAME &&
    isValidAntigravityAccountId(basename(path))
  )
}

export function profileHome(home?: AgentSessionAccountHome) {
  return home &&
    isLegacyAgentSessionAccountHome(home) &&
    home.variable === 'GEMINI_HOME' &&
    isProfilePath(home.path)
    ? home.path
    : undefined
}

export async function checkProfile(path: string, data: string, user: string) {
  if ((await requireAntigravityProfile(data, basename(path), user)) !== path) {
    throw new Error('Unexpected Antigravity account home')
  }
}

export async function ensurePrivateSlot(slot: string) {
  for (const path of [
    dirname(slot),
    slot,
    join(slot, 'conversations'),
    join(slot, 'brain'),
    join(slot, 'cache')
  ]) {
    await mkdir(path, { recursive: true, mode: 0o700 })
    await profileDirectoryIdentity(path)
  }
}

export async function copyProfileLogin(profile: string, target: string) {
  if (target === antigravityProfileAppDataDir(profile)) {
    throw new Error('Antigravity needs a separate login copy')
  }
  const credential = await profileCredential(profile)
  const active = basename(credential.path)
  for (const name of ANTIGRAVITY_LOGIN_FILES) {
    if (name !== active) {
      await rm(join(target, name), { force: true })
    }
  }
  await writeCredentialFileAtomic(
    join(target, active),
    Buffer.from(credential.login.contents),
    async () => {
      await credential.assertCurrent()
      return true
    },
    true
  )
  if (credential.login.unified) {
    await writeUnifiedSessionFlag(join(target, ANTIGRAVITY_UNIFIED_SESSION_FILE))
  }
  await credential.assertCurrent()
}

export async function profileHistorySource(
  profile: string,
  data: string,
  user: string,
  id: string,
  previousSlot: string,
  assertCurrent?: () => void
) {
  const canonical = antigravityProfileAppDataDir(profile)
  for (const source of [
    previousSlot,
    canonical,
    antigravityProfileAppDataDir(join(user, '.gemini')),
    join(data, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME),
    join(data, ANTIGRAVITY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME)
  ]) {
    assertCurrent?.()
    if (await hasCommittedAntigravityConversationDb(source, id)) {
      return source
    }
  }
  return (
    (await findAntigravitySlotForConversation(profile, id, { userHome: user, assertCurrent })) ??
    (await findAntigravitySlotForConversation(data, id, { userHome: user, assertCurrent })) ??
    canonical
  )
}

export function profileAcpSpec(
  base: AcpLaunchSpec,
  profile: string,
  namingFolder?: string
): AcpLaunchSpec {
  const app = antigravityProfileAppDataDir(profile)
  const id = basename(profile)
  const home = { variable: 'GEMINI_HOME', path: profile }
  const args = (target: string) => {
    const dir = relative(profile, target)
    if (isAbsolute(dir)) {
      throw new Error('Antigravity needs a folder on the profile drive')
    }
    return ['--gemini-dir', profile, '--app-data-dir', dir]
  }
  const prepareProbe = async (target: string) => {
    const probeArgs = args(target)
    await copyProfileLogin(profile, target)
    await shareAntigravityInstallationId(app, target)
    await copyFile(join(app, 'settings.json'), join(target, 'settings.json')).catch(
      (error: unknown) => {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          throw error
        }
      }
    )
    return probeArgs
  }
  function boundHome(bound: AgentSessionAccountHome = home) {
    if (profileHome(bound) !== profile) {
      throw new Error('Antigravity profile mismatch')
    }
    return home
  }
  return {
    ...base,
    args: (options) => [...base.args(options), ...args(namingFolder ?? app)],
    env: { ...base.env, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_UNIFIED_LOGIN: 'true' },
    readsAntigravityChatAuth: false,
    scrubEnvironment: (env, inherited) => scrubAgyOrcaHomeEnvironment(env, inherited),
    captureAuthSnapshot: undefined,
    onAuthObserved: undefined,
    launchGate: undefined,
    launchAccount: {
      atLaunch: async () => id,
      current: () => id,
      target: () => id,
      launchedId: () => id
    },
    account: {
      pin: { accountHomeVariable: home.variable },
      recordsLaunchHome: true,
      resolve: async () => home,
      environment: (bound, env) => ({ ...env, GEMINI_HOME: boundHome(bound).path }),
      prepare: async (env, _config, assertCurrent, purpose) => {
        try {
          await checkProfile(profile, getProfileUserDataPath(), antigravityUserHome(env))
          assertCurrent?.()
          await (namingFolder ? prepareProbe(namingFolder) : profileCredential(profile))
        } catch (cause) {
          if (purpose === 'listing') {
            throw new AcpListingRefused('Antigravity profile is unavailable', { cause })
          }
          throw cause
        }
      }
    },
    configuredModel: async () => (await readAntigravityAppSettings(app))?.model,
    ownPermissionGrantsFullAccess: async () =>
      (await readAntigravityAppSettings(app))?.toolPermission === 'always-proceed',
    modelConfigFiles: () => [join(app, 'settings.json')],
    modelDiscovery: agySessionModelDiscovery(profile, prepareProbe),
    prepareSessionStore: namingFolder
      ? undefined
      : (input) =>
          base.prepareSessionStore!({ ...input, accountHome: boundHome(input.accountHome) }),
    prepareCopyStore: namingFolder
      ? undefined
      : (input) => base.prepareCopyStore!({ ...input, accountHome: boundHome(input.accountHome) })
  }
}
