import { AcpListingRefused } from '../../acp/discovery/acp-listing-refused'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { scrubAgyOrcaHomeEnvironment } from '../antigravity-agy-orca-home-environment'
import { antigravityUserHome } from '../antigravity-chat-user-skills'
import { readAntigravityAppSettings } from '../antigravity-cli-settings'
import { copyProfileLogin } from './antigravity-slot-credentials'
import { agySessionModelDiscovery } from '../agy-session-model-discovery'
import { homedir } from 'node:os'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { basename, isAbsolute, join, relative } from 'node:path'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import * as homes from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { openDirectory } from '../../../shared/open-directory'
import { isProfilePath, privateFile } from './antigravity-history-destination'
import { ANTIGRAVITY_AGY_CHAT_HOME_FOLDER } from '../antigravity-agy-orca-home'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from '../antigravity-chat-home'
import * as slots from '../antigravity-session-slot-lookup'
import { profileCredential } from './antigravity-profile-credential'
import * as profiles from './antigravity-profile-paths'

type Home = homes.AgentSessionAccountHome
export { isProfilePath }
export const profileHome = (home?: Home) =>
  home &&
  homes.isLegacyAgentSessionAccountHome(home) &&
  home.variable === 'GEMINI_HOME' &&
  isProfilePath(home.path)
    ? home.path
    : undefined
export async function checkProfile(path: string, data: string, user: string) {
  if ((await profiles.requireAntigravityProfile(data, basename(path), user)) !== path) {
    throw new Error('Unexpected Antigravity account home')
  }
}
export async function ensurePrivateSlot(slot: string) {
  for (const name of ['..', '', 'conversations', 'brain', 'cache']) {
    const path = join(slot, name)
    await mkdir(path, { recursive: true, mode: 0o700 })
    await profiles.profileDirectoryIdentity(path)
  }
  const identity = await profiles.profileDirectoryIdentity(slot)
  const dir = join(slot, 'conversations')
  for await (const { name } of await openDirectory(dir)) {
    if (name.toLowerCase().includes('.db')) {
      await privateFile(join(dir, name))
    }
  }
  await rm(join(slot, 'cache', 'acp-auth-state.json'), { force: true })
  return identity
}
export async function profileHistorySource(
  profile: string,
  data: string,
  user: string,
  id: string,
  prev: string,
  assertCurrent?: () => void
) {
  const canonical = profiles.antigravityProfileAppDataDir(profile)
  const sources = [
    canonical,
    ...new Set([user, homedir()].map((home) => join(home, '.gemini', 'antigravity-cli'))),
    prev,
    join(data, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME),
    join(data, ANTIGRAVITY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME)
  ]
  for (const source of sources) {
    assertCurrent?.()
    if (await slots.hasCommittedAntigravityConversationDb(source, id)) {
      return source
    }
  }
  const find = (root: string) =>
    slots.findAntigravitySlotForConversation(root, id, { userHome: user, assertCurrent })
  return (await find(profile)) ?? (await find(data)) ?? canonical
}
export function profileAcpSpec(
  base: AcpLaunchSpec,
  profile: string,
  naming?: string
): AcpLaunchSpec {
  const app = profiles.antigravityProfileAppDataDir(profile)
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
    await copyFile(join(app, 'settings.json'), join(target, 'settings.json')).catch((e: unknown) =>
      isENOENT(e) ? undefined : Promise.reject(e)
    )
    return probeArgs
  }
  const fn = () => id
  const boundHome = (bound: Home = home) => {
    if (profileHome(bound) !== profile) {
      throw new Error('Antigravity profile mismatch')
    }
    return home
  }
  const withBound = <T extends { accountHome?: Home }, R>(run: (input: T) => R) =>
    naming ? undefined : (input: T) => run({ ...input, accountHome: boundHome(input.accountHome) })
  return {
    ...base,
    args: (options) => [...base.args(options), ...args(naming ?? app)],
    env: { ...base.env, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_UNIFIED_LOGIN: 'true' },
    readsAntigravityChatAuth: false,
    scrubEnvironment: (env, inherited) => scrubAgyOrcaHomeEnvironment(env, inherited),
    captureAuthSnapshot: undefined,
    onAuthObserved: undefined,
    launchGate: undefined,
    launchAccount: { atLaunch: async () => id, current: fn, target: fn, launchedId: fn },
    account: {
      pin: { accountHomeVariable: home.variable },
      recordsLaunchHome: true,
      resolve: async () => home,
      environment: (bound, env) => ({ ...env, GEMINI_HOME: boundHome(bound).path }),
      prepare: async (env, _config, assertCurrent, purpose) => {
        try {
          await checkProfile(profile, getProfileUserDataPath(), antigravityUserHome(env))
          assertCurrent?.()
          await (naming ? prepareProbe(naming) : profileCredential(profile))
        } catch (cause) {
          throw purpose === 'listing'
            ? new AcpListingRefused('Antigravity profile is unavailable', { cause })
            : cause
        }
      }
    },
    configuredModel: async () => (await readAntigravityAppSettings(app))?.model,
    ownPermissionGrantsFullAccess: async () =>
      (await readAntigravityAppSettings(app))?.toolPermission === 'always-proceed',
    modelConfigFiles: () => [join(app, 'settings.json')],
    modelDiscovery: agySessionModelDiscovery(profile, prepareProbe),
    prepareSessionStore: withBound(base.prepareSessionStore!),
    prepareCopyStore: withBound(base.prepareCopyStore!)
  }
}
