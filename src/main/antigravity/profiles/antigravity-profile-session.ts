import { AGY_FILE_STORAGE } from './agy-file-storage'
import { profileAccounts } from './antigravity-profile-accounts'
import { privateEntry } from '../antigravity-private-file'
import { retiredSlots, skipAbsent } from './agy-profile-retirement'
import { isNativeChatScratchFolderName } from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { AGY_HOST_SELECTION } from '../agy-account-selection'
import { agyProfileRoutingEnabled } from '../../../shared/shell/launch/agents/agy-shell-function'
import { antigravityHostAccountHome } from '../antigravity-host-acp'
import * as launch from './agy-profile-launch'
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

const { selectedAgyProfile, rejectAgyDirectoryOverrides, pinnedProfile } = launch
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
  (await pinnedProfile(data, basename(path), user)) === path ||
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
  const [managed, seen] = [agyProfileRoutingEnabled(), new Set<string>()]
  let [best, newest] = [canonical, -1n]
  const consider = async (source: string) => {
    const fresh = !seen.has(source)
    seen.add(source)
    if (fresh && (await slots.hasCommittedAntigravityConversationDb(source, id))) {
      if (!managed) {
        return source
      }
      const [db, brain] = [join(source, 'conversations', `${id}.db`), join(source, 'brain')]
      let time = (await privateEntry(db))!.mtimeNs
      const walk = async (path: string, wal = false): Promise<void> => {
        const e = await privateEntry(path)
        time = e?.isFile() && (!wal || e.size) && e.mtimeNs > time ? e.mtimeNs : time
        if (!wal && e?.isDirectory()) {
          for await (const item of await openDirectory(path)) {
            assertCurrent?.()
            await walk(join(path, item.name))
          }
        }
      }
      await walk(`${db}-wal`, true)
      await ((await privateEntry(brain))?.isDirectory() && walk(join(brain, id)))
      if (time > newest || (time === newest && source < best)) {
        ;[newest, best] = [time, source]
      }
    }
    return null
  }
  const sources = [
    canonical,
    ...new Set([user, homedir()].map((h) => join(h, '.gemini', 'antigravity-cli'))),
    ...(okPrev ? [prev] : []),
    join(data, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME),
    join(data, ANTIGRAVITY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME)
  ]
  for (const source of sources) {
    assertCurrent?.()
    if (await consider(source)) {
      return source
    }
  }
  const options = { userHome: user, assertCurrent, excludeSlotDir: prev }
  const find = (root: string) => slots.findInAntigravitySlots(root, consider, options)
  const [hit, chat] = [(await find(profile)) ?? (await find(data)), basename(prev)]
  const scan = managed && isNativeChatScratchFolderName(chat)
  for (const parent of scan ? await retiredSlots(profileAccounts(data), chat, assertCurrent) : []) {
    assertCurrent?.()
    const slot = join(parent, chat)
    try {
      for (const dir of [dirname(parent), parent, slot, join(slot, 'conversations')]) {
        await profiles.privateDirectory(dir, false)
      }
      await consider(slot)
    } catch (error) {
      skipAbsent(error, parent)
    }
  }
  assertCurrent?.()
  return hit ?? best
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
    launchGate: agyProfileRoutingEnabled() ? base.launchGate : undefined,
    launchAccount: {
      atLaunch: async () => id,
      current: fn,
      target: fn,
      spawned: agyProfileRoutingEnabled() ? AGY_HOST_SELECTION.spawned : undefined,
      launchedId: fn
    },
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
