import { antigravityBillingAccountId } from '../agy-usage-limit-accounts'
import { writeAntigravityChatSettings } from '../antigravity-chat-account'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { AGY_FILE_STORAGE } from './agy-file-storage'
import { privateEntry } from '../antigravity-private-file'
import { AGY_HOST_SELECTION } from '../agy-account-selection'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { antigravityHostAccountHome, isAntigravityHostAccountHome } from '../antigravity-host-acp'
import { savedChatAuthUsesAgyLogin } from '../antigravity-chat-auth-method'
import * as launch from './agy-profile-launch'
import { AcpListingRefused } from '../../acp/discovery/acp-listing-refused'
import type { AcpHostBackendSettings, AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { scrubAgyOrcaHomeEnvironment } from '../antigravity-agy-orca-home-environment'
import { antigravityUserHome } from '../antigravity-chat-user-skills'
import { readAntigravityAppSettings } from '../antigravity-cli-settings'
import { copyProfileLogin } from './antigravity-slot-credentials'
import { agySessionModelDiscovery } from '../agy-session-model-discovery'
import { homedir } from 'node:os'
import assert from 'node:assert/strict'
import { chmod, copyFile, mkdir, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import * as homes from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { openDirectory } from '../../../shared/open-directory'
import { fail, isProfilePath, privateFile } from './antigravity-history-destination'
import {
  antigravityOrcaHomeFolder,
  ANTIGRAVITY_AGY_CHAT_HOME_FOLDER
} from '../antigravity-agy-orca-home'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from '../antigravity-chat-home'
import * as slots from '../antigravity-session-slot-lookup'
import { profileCredential } from './antigravity-profile-credential'
import * as profiles from './antigravity-profile-paths'

const { selectedAgyProfile, rejectAgyDirectoryOverrides, pinnedProfile } = launch
/** A Google chat's home names its history; the login it launches on is the host's current pick. */
export async function agyLaunchHome(home: Home, data: string, settings: Settings): Promise<Home> {
  const saved = profileHome(home)
  if (
    !agyProfileRoutingEnabled() ||
    !(saved || isAntigravityHostAccountHome(home) || antigravityOrcaHomeFolder(home)) ||
    !savedChatAuthUsesAgyLogin(settings.antigravityChatAuth)
  ) {
    return home
  }
  const orca = antigravityOrcaHomeFolder(home)
  const userHome = saved || orca ? homedir() : dirname(homes.agentSessionAccountHomePath(home)!)
  const profile = await selectedAgyProfile(data, userHome)
  return profile
    ? { variable: 'GEMINI_HOME', path: profile.profileDir }
    : orca
      ? home
      : antigravityHostAccountHome(userHome)
}

type Home = homes.AgentSessionAccountHome
type Settings = AcpHostBackendSettings
export { isProfilePath }
export const profileHome = (h?: Home) => {
  const leg = h && homes.isLegacyAgentSessionAccountHome(h) && h.variable === 'GEMINI_HOME'
  return leg && isProfilePath(h.path) ? h.path : undefined
}
export const checkProfile = async (path: string, data: string, user: string) =>
  (await pinnedProfile(data, basename(path), user)) === path ||
  fail('Unexpected Antigravity account home')
export async function ensurePrivateSlot(slot: string) {
  for (const name of ['..', '', 'conversations', 'brain', 'cache']) {
    const p = join(slot, name)
    await mkdir(p, { recursive: true, mode: 0o700 })
    // agy itself creates some of these in slots made before private accounts.
    assert((await privateEntry(p))?.isDirectory())
    if (process.platform !== 'win32') {
      await chmod(p, 0o700)
    }
    await profiles.profileDirectoryIdentity(p)
  }
  const identity = await profiles.profileDirectoryIdentity(slot)
  const dir = join(slot, 'conversations')
  for await (const { name } of await openDirectory(dir)) {
    await (name.toLowerCase().includes('.db') ? privateFile(join(dir, name)) : undefined)
  }
  await rm(join(slot, 'cache', 'acp-auth-state.json'), { force: true })
  return identity
}
type Src = { data: string; user: string; id: string }
/** Where a conversation with no database in its chat's own folder yet is copied from. */
export async function chatHistorySource(i: Src, assertCurrent?: () => void) {
  const sources = [
    ...[i.user, homedir()].map((h) => join(h, '.gemini', 'antigravity-cli')),
    join(i.data, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME),
    join(i.data, ANTIGRAVITY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME)
  ]
  for (const source of new Set(sources)) {
    assertCurrent?.()
    if (await slots.hasCommittedAntigravityConversationDb(source, i.id)) {
      return source
    }
  }
  const options = { userHome: i.user, assertCurrent }
  return slots.findAntigravitySlotForConversation(i.data, i.id, options)
}
export function profileAcpSpec(base: AcpLaunchSpec, profile: string, name?: string): AcpLaunchSpec {
  const [app, id] = [profiles.antigravityProfileAppDataDir(profile), basename(profile)]
  const [settings, home] = [join(app, 'settings.json'), { variable: 'GEMINI_HOME', path: profile }]
  const args = (t: string) => {
    const dir = relative(profile, t)
    return isAbsolute(dir)
      ? fail('Antigravity needs a folder on the profile drive')
      : ['--gemini-dir', profile, '--app-data-dir', dir]
  }
  const probe = async (target: string, auth?: AntigravityChatAuthConfig) => {
    const a = args(target)
    await copyProfileLogin(profile, target)
    const no = (e: unknown) => (isENOENT(e) ? undefined : Promise.reject(e))
    await (agyProfileRoutingEnabled() && auth?.method === 'oauth-business'
      ? writeAntigravityChatSettings(profile, auth, {}, undefined, target)
      : copyFile(settings, join(target, 'settings.json')).catch(no))
    return a
  }
  const updatedAt = AGY_HOST_SELECTION.updatedAt(id)
  const fn = () => id
  const wrap = <T extends { accountHome?: Home }, R>(run: (i: T) => R) =>
    name ? undefined : (i: T) => run({ ...i, accountHome: home })
  const cfg = () => readAntigravityAppSettings(app)
  return {
    ...base,
    args: (options) => {
      const [acp, ...rest] = base.args(options)
      return [acp, ...args(name ?? app), ...rest]
    },
    commandSettingArgs: (tokens) => {
      if (tokens.length) {
        throw new Error('Managed agy requires a command without prefix arguments.')
      }
      return []
    },
    userLaunchArgs: (tokens, env, cwd) => {
      rejectAgyDirectoryOverrides(['acp', ...tokens])
      return base.userLaunchArgs!(tokens, env, cwd)
    },
    env: {
      ...base.env,
      ...AGY_FILE_STORAGE,
      GEMINI_HOME: profile,
      ORCA_AGY_PIN: `id:${id}`,
      ORCA_AGY_HOST_HOME: homedir(),
      ORCA_AGY_USER_DATA: dirname(dirname(profile))
    },
    readsAntigravityChatAuth: false,
    scrubEnvironment: scrubAgyOrcaHomeEnvironment,
    captureAuthSnapshot: undefined,
    onAuthObserved: undefined,
    onReply:
      agyProfileRoutingEnabled() && updatedAt !== undefined
        ? (started) => {
            void import('../../rate-limits/providers/antigravity/antigravity-profile-usage')
              .then(({ profileAccepted }) => profileAccepted(id, updatedAt, started))
              .catch((error: unknown) =>
                console.warn('[antigravity] Could not clear sign-out:', error)
              )
          }
        : undefined,
    launchGate: agyProfileRoutingEnabled() ? base.launchGate : undefined,
    launchAccount: {
      atLaunch: async () => id,
      current: fn,
      target: fn,
      spawned: agyProfileRoutingEnabled() ? AGY_HOST_SELECTION.spawned : undefined,
      launchedId: (launch) =>
        agyProfileRoutingEnabled()
          ? antigravityBillingAccountId(launch.antigravityChatAuth, id, false)
          : id
    },
    account: {
      pin: { accountHomeVariable: home.variable },
      resolve: async () => home,
      environment: (_home, e) => ({ ...e, GEMINI_HOME: profile }),
      prepare: async (env, auth, assertCurrent, purpose) => {
        try {
          await checkProfile(profile, getProfileUserDataPath(), antigravityUserHome(env))
          assertCurrent?.()
          await (name ? probe(name, auth) : profileCredential(profile))
        } catch (cause) {
          const refused = new AcpListingRefused('Antigravity profile is unavailable', { cause })
          throw purpose === 'listing' ? refused : cause
        }
      }
    },
    configuredModel: async () => (await cfg())?.model,
    ownPermissionGrantsFullAccess: async () => (await cfg())?.toolPermission === 'always-proceed',
    modelConfigFiles: () => [settings],
    modelDiscovery: agySessionModelDiscovery(profile, probe),
    prepareSessionStore: wrap(base.prepareSessionStore!),
    prepareCopyStore: wrap(base.prepareCopyStore!)
  }
}
