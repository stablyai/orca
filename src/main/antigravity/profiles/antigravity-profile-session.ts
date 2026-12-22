import { AGY_FILE_STORAGE } from './agy-file-storage'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { antigravityHostAccountHome } from '../antigravity-host-acp'
import { selectedAgyProfile, rejectAgyDirectoryOverrides } from './agy-profile-launch'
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
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { lstatIfPresent as has } from '../../filesystem/merged-directory-link'
import * as homes from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { openDirectory } from '../../../shared/open-directory'
import { fail, isProfilePath, privateFile } from './antigravity-history-destination'
import { ANTIGRAVITY_AGY_CHAT_HOME_FOLDER } from '../antigravity-agy-orca-home'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from '../antigravity-chat-home'
import * as slots from '../antigravity-session-slot-lookup'
import { profileCredential } from './antigravity-profile-credential'
import * as profiles from './antigravity-profile-paths'

export async function agySessionHome(data: string, userHome: string): Promise<Home> {
  const profile = agyProfileRoutingEnabled() ? await selectedAgyProfile(data, userHome) : null
  return profile
    ? { variable: 'GEMINI_HOME', path: profile.profileDir }
    : antigravityHostAccountHome(userHome)
}

type Home = homes.AgentSessionAccountHome
export { isProfilePath }
export const profileHome = (h?: Home) => {
  const leg = h && homes.isLegacyAgentSessionAccountHome(h) && h.variable === 'GEMINI_HOME'
  return leg && isProfilePath(h.path) ? h.path : undefined
}
export const checkProfile = async (path: string, data: string, user: string) =>
  (await profiles.requireAntigravityProfile(data, basename(path), user)) === path ||
  fail('Unexpected Antigravity account home')
export async function ensurePrivateSlot(slot: string) {
  for (const name of ['..', '', 'conversations', 'brain', 'cache']) {
    const p = join(slot, name)
    await mkdir(p, { recursive: true, mode: 0o700 })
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
type Src = { profile: string; data: string; user: string; id: string; prev: string }
export async function profileHistorySource(i: Src, assertCurrent?: () => void) {
  const { profile, data, user, id, prev } = i
  const canonical = profiles.antigravityProfileAppDataDir(profile)
  const roots = await slots.validAntigravitySessionSlotRoots(data, { userHome: user })
  const okPrev = roots.includes(dirname(prev)) && Boolean((await has(prev))?.isDirectory())
  const sources = [
    canonical,
    ...new Set([user, homedir()].map((h) => join(h, '.gemini', 'antigravity-cli'))),
    ...(okPrev ? [prev] : []),
    join(data, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME),
    join(data, ANTIGRAVITY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME)
  ]
  for (const s of sources) {
    assertCurrent?.()
    if (await slots.hasCommittedAntigravityConversationDb(s, id)) {
      return s
    }
  }
  const opts = { userHome: user, assertCurrent }
  const find = (r: string) => slots.findAntigravitySlotForConversation(r, id, opts)
  return (await find(profile)) ?? (await find(data)) ?? canonical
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
  const probe = async (target: string) => {
    const a = args(target)
    await copyProfileLogin(profile, target)
    const no = (e: unknown) => (isENOENT(e) ? undefined : Promise.reject(e))
    await copyFile(settings, join(target, 'settings.json')).catch(no)
    return a
  }
  const fn = () => id
  const bound = (b: Home = home) =>
    profileHome(b) === profile ? home : fail('Antigravity profile mismatch')
  const wrap = <T extends { accountHome?: Home }, R>(run: (i: T) => R) =>
    name ? undefined : (i: T) => run({ ...i, accountHome: bound(i.accountHome) })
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
      ORCA_AGY_USER_DATA: dirname(dirname(profile))
    },
    readsAntigravityChatAuth: false,
    scrubEnvironment: scrubAgyOrcaHomeEnvironment,
    captureAuthSnapshot: undefined,
    onAuthObserved: undefined,
    launchGate: undefined,
    launchAccount: { atLaunch: async () => id, current: fn, target: fn, launchedId: fn },
    account: {
      pin: { accountHomeVariable: home.variable },
      recordsLaunchHome: true,
      resolve: async () => home,
      environment: (b, e) => ({ ...e, GEMINI_HOME: bound(b).path }),
      prepare: async (env, _cfg, assertCurrent, purpose) => {
        try {
          await checkProfile(profile, getProfileUserDataPath(), antigravityUserHome(env))
          assertCurrent?.()
          await (name ? probe(name) : profileCredential(profile))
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
