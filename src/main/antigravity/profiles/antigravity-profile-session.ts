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
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { openDirectory } from '../../../shared/open-directory'
import { privateFile } from './antigravity-history-destination'
import { ANTIGRAVITY_AGY_CHAT_HOME_FOLDER } from '../antigravity-agy-orca-home'
import { ANTIGRAVITY_CHAT_HOME_FOLDER } from '../antigravity-chat-home'
import * as slots from '../antigravity-session-slot-lookup'
import { profileCredential } from './antigravity-profile-credential'
import * as profiles from './antigravity-profile-paths'

const { selectedAgyProfile, rejectAgyDirectoryOverrides, pinnedProfile } = launch
export async function agySessionHome(
  data: string,
  userHome: string
): Promise<AgentSessionAccountHome> {
  const profile = agyProfileRoutingEnabled() ? await selectedAgyProfile(data, userHome) : null
  return profile
    ? { variable: 'GEMINI_HOME', path: profile.profileDir }
    : antigravityHostAccountHome(userHome)
}

export function isProfilePath(path: string) {
  return (
    isAbsolute(path) &&
    basename(dirname(path)) === profiles.ANTIGRAVITY_PROFILES_DIR_NAME &&
    profiles.isValidAntigravityAccountId(basename(path))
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
  if ((await pinnedProfile(data, basename(path), user)) !== path) {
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
  previousSlot: string,
  cancel?: (() => void) | AbortSignal
) {
  const assertCurrent = typeof cancel === 'function' ? cancel : () => cancel?.throwIfAborted()
  const canonical = profiles.antigravityProfileAppDataDir(profile)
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
  for (const source of [
    canonical,
    ...new Set([user, homedir()].map((home) => join(home, '.gemini', 'antigravity-cli'))),
    previousSlot,
    join(data, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME),
    join(data, ANTIGRAVITY_CHAT_HOME_FOLDER, ANTIGRAVITY_ACP_HOME)
  ]) {
    assertCurrent?.()
    if (await consider(source)) {
      return source
    }
  }
  const options = { userHome: user, assertCurrent, excludeSlotDir: previousSlot }
  const find = (root: string) => slots.findInAntigravitySlots(root, consider, options)
  const [hit, chat] = [(await find(profile)) ?? (await find(data)), basename(previousSlot)]
  const scan = managed && isNativeChatScratchFolderName(chat)
  for (const parent of scan ? await retiredSlots(profileAccounts(data), chat, cancel) : []) {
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
  assertCurrent()
  return hit ?? best
}

export function profileAcpSpec(
  base: AcpLaunchSpec,
  profile: string,
  namingFolder?: string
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
    args: (options) => {
      const [acp, ...rest] = base.args(options)
      return [acp, ...args(namingFolder ?? app), ...rest]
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
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
      GEMINI_HOME: profile,
      ORCA_AGY_PIN: `id:${id}`,
      ORCA_AGY_USER_DATA: dirname(dirname(profile))
    },
    readsAntigravityChatAuth: false,
    scrubEnvironment: (env, inherited) => scrubAgyOrcaHomeEnvironment(env, inherited),
    captureAuthSnapshot: undefined,
    onAuthObserved: undefined,
    launchGate: agyProfileRoutingEnabled() ? base.launchGate : undefined,
    launchAccount: {
      atLaunch: async () => id,
      current: () => id,
      target: () => id,
      spawned: agyProfileRoutingEnabled() ? AGY_HOST_SELECTION.spawned : undefined,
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
