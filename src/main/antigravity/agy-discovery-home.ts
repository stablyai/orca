import { writeAntigravityChatSettings } from './antigravity-chat-account'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { AGY_FILE_STORAGE } from './profiles/agy-file-storage'
import { readAgyHostLogin } from './agy-login-copy'
import { stagedNonGoogle } from './agy-non-google-auth'
import { envSelectsAgyAdcAuth as adc, envValue } from './antigravity-chat-credential'
import * as profiles from './profiles/antigravity-profile-paths'
import { copyProfileLogin as login } from './profiles/antigravity-slot-credentials'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { chmod, copyFile, mkdir, mkdtemp, stat, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { copyPath } from '../../shared/copy-path'
import {
  fileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import {
  ensureOwnedTempStagingRoot,
  removeOwnedDirectory,
  sweepExpiredOwnedDirectories
} from '../filesystem/owned-temp-staging-root'
import { inspectProcessSignal } from '../daemon/endpoint/identity/daemon-process-inspection'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from './antigravity-cli-settings'
import { copyAntigravityUserSkills } from './antigravity-private-skills-copy'
import { shareAntigravityInstallationId } from './antigravity-installation-id'
import {
  hasCrossProcessAntigravityCredentialSwitch,
  waitForAntigravityCredentialSwitchSettlement
} from './native-file-credential-switch-wait'
import {
  antigravityUsesFileStoreAsync,
  reconcileAbandonedAntigravityCredentialSwitch
} from './native-file-credentials'
import {
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  antigravityTokenFileForSlot,
  resolveActiveAntigravitySlot,
  writeUnifiedSessionFlag
} from './native-credential-slot'

const storage = 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE'
const hosts = new WeakMap<object, string>()
export const hostEnv = (env: Readonly<Record<string, string>>) =>
  hosts.has(env) ? { ...env, [storage]: hosts.get(env)! } : env
export function forceFileStorage(env: Readonly<Record<string, string>>) {
  if (agyProfileRoutingEnabled() && !hosts.has(env)) {
    hosts.set(env, env[storage] ?? process.env[storage] ?? '')
    Object.assign(env, AGY_FILE_STORAGE)
  }
}
const SWITCHING = 'Antigravity is switching accounts; try again in a moment.'

// A crashed host's stdio child can briefly outlive it while its supervisor drains.
const CRASH_GRACE_MS = 5 * 60_000

/** An isolated home may contain a login. Only reap private runs whose creating host is gone. */
export async function agyDiscoveryFolder(dataDirectory: string) {
  const root = join(dataDirectory, 'agy-discovery')
  if (!(await ensureOwnedTempStagingRoot(root))) {
    throw new Error('Antigravity discovery needs a private directory')
  }
  await sweepExpiredOwnedDirectories(root, {
    nowMs: Date.now(),
    ttlMs: CRASH_GRACE_MS,
    ownsEntry: (name) => {
      const match = /^run-([1-9]\d*)-[a-zA-Z0-9._-]{6}$/.exec(name)
      return match !== null && inspectProcessSignal(Number(match[1])) === 'missing'
    }
  })
  const path = await mkdtemp(join(root, `run-${process.pid}-`))
  return {
    path,
    remove: () =>
      removeOwnedDirectory(path).catch((error: unknown) => {
        console.warn('[antigravity] discovery folder could not be removed:', error)
      })
  }
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

function ignoreMissing(error: unknown): void {
  if (!isMissing(error)) {
    throw error
  }
}

async function stage(source: string, destination: string) {
  const opened = await openLocalRegularFile(source).catch((error: unknown) => {
    if (isMissing(error)) {
      return null
    }
    throw error
  })
  if (!opened) {
    return
  }
  try {
    if (opened.stats.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
      throw fileTooLargeError(opened.stats.size, ANTIGRAVITY_SETTINGS_MAX_BYTES)
    }
    const content = await readLocalFileBounded(
      opened.handle,
      ANTIGRAVITY_SETTINGS_MAX_BYTES,
      opened.stats.size
    )
    await writeFile(destination, content, { mode: 0o600 })
    return content
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

/** agy recovers interrupted turns on startup. Give probes the account's inputs but never its
 *  conversation store; a refresh of a copied file credential must not rewrite the live login. */
export async function agyDiscoveryHomeArgs(
  folder: string,
  sourceHome?: string,
  options?: {
    auth?: AntigravityChatAuthConfig
    google?: boolean
    includeUserGatewayConfig?: boolean
    env?: NodeJS.ProcessEnv
    /** Whose `~/.gemini` holds a keyring host's unified flag when `sourceHome` is an Orca home. */
    userHome?: string
  }
): Promise<string[]> {
  const route = agyProfileRoutingEnabled()
  const managed =
    sourceHome &&
    route &&
    isAbsolute(sourceHome) &&
    basename(dirname(sourceHome)) === profiles.ANTIGRAVITY_PROFILES_DIR_NAME &&
    profiles.isValidAntigravityAccountId(basename(sourceHome))
  const personal = sourceHome && basename(sourceHome) === '.gemini'
  const gateway = options?.includeUserGatewayConfig ?? personal
  const probe = route && personal && gateway
  const home = join(folder, probe ? '.gemini' : 'agy-home')
  const appData = managed || !sourceHome || personal ? 'antigravity-cli' : ANTIGRAVITY_ACP_HOME
  const target = join(home, appData)
  await mkdir(target, { recursive: true, mode: 0o700 })
  // agy writes migration markers and configuration here even during discovery.
  await mkdir(join(home, 'config'), { mode: 0o700 })
  if (sourceHome) {
    const from = join(sourceHome, appData)
    if (route) {
      if (probe || !personal) {
        await copyAntigravityUserSkills(home, sourceHome, [
          [
            ['config', 'skills'],
            ['config', 'skills']
          ],
          [['skills'], ['skills']],
          [
            [appData, 'skills'],
            [appData, 'skills']
          ]
        ])
      }
    } else {
      for (const path of [join('config', 'skills'), 'skills', join(appData, 'skills')]) {
        const directory = join(sourceHome, path)
        try {
          if ((await stat(directory)).isDirectory()) {
            await symlink(
              directory,
              join(home, path),
              process.platform === 'win32' ? 'junction' : 'dir'
            )
          }
        } catch (error) {
          // A junction cannot target a network home; the probe still answers without those skills.
          if (!isMissing(error)) {
            console.warn('[antigravity] user skills not linked into the discovery home:', error)
          }
        }
      }
    }
    const [config, name] = [join('config', 'config.json'), 'settings.json']
    const env = options?.env ?? process.env
    const shortcut = probe && (envValue(env, 'AGY_LLM_GATEWAY_URL')?.trim() || adc(env))
    const settings =
      managed && options?.auth?.method === 'oauth-business'
        ? await writeAntigravityChatSettings(home, options.auth, {}, undefined, target)
        : probe && !shortcut
          ? await stage(join(from, name), join(target, name))
          : await copyFile(join(from, name), join(target, name)).catch(ignoreMissing)
    const user = gateway ? await stage(join(sourceHome, config), join(home, config)) : undefined
    await (managed ? login(sourceHome, target) : shareAntigravityInstallationId(from, target))
    if (managed || shortcut || (probe && (await stagedNonGoogle(env, settings, user)))) {
      return ['--gemini-dir', home, '--app-data-dir', appData]
    }
    const keyringBypassed = await antigravityUsesFileStoreAsync(env)
    const slot = await resolveActiveAntigravitySlot({
      userHome: options?.userHome ?? dirname(sourceHome),
      appDataDir: from,
      keyringBypassed,
      env
    })
    if (slot === 'unreadable') {
      throw new Error("Antigravity's login could not be read; try again in a moment.")
    }
    const tokenName = antigravityTokenFileForSlot(slot)
    const tokenSource = join(from, tokenName)
    const tokenCopy = join(target, tokenName)
    // copyFile keeps the source's mode, which agy may have left wider than private.
    const copyToken = () =>
      copyFile(tokenSource, tokenCopy)
        .then(() => (process.platform === 'win32' ? undefined : chmod(tokenCopy, 0o600)))
        .then(() => true)
    const copied = await copyToken().catch(async (error) => {
      const retry = !route && appData === 'antigravity-cli' && process.platform !== 'win32'
      if (retry && isMissing(error)) {
        const settlement = await waitForAntigravityCredentialSwitchSettlement(tokenSource)
        if (settlement === 'pending') {
          const recovery = await reconcileAbandonedAntigravityCredentialSwitch(tokenSource)
          if (recovery.status !== 'reconciled') {
            throw new Error(SWITCHING)
          }
        } else if (settlement !== 'settled') {
          throw new Error(SWITCHING)
        }
        return copyToken().catch(async (retryError) => {
          if (
            isMissing(retryError) &&
            (await hasCrossProcessAntigravityCredentialSwitch(tokenSource))
          ) {
            throw new Error(SWITCHING)
          }
          ignoreMissing(retryError)
          return false
        })
      }
      ignoreMissing(error)
      if (route && (options?.google ?? personal) && !keyringBypassed) {
        const contents = await readAgyHostLogin(options?.userHome ?? dirname(sourceHome), slot)
        if (contents) {
          await writeFile(tokenCopy, contents, { mode: 0o600, flag: 'wx' })
          return true
        }
      }
      if (route && slot === 'unified') {
        throw new Error(SWITCHING)
      }
      return false
    })
    // A keyring host keeps its flag outside agy's app data, where a copy would never be read.
    if (copied && slot === 'unified' && (keyringBypassed || route)) {
      await writeUnifiedSessionFlag(join(target, ANTIGRAVITY_UNIFIED_SESSION_FILE))
    }
    // agy uses the age of its keyring-timeout marker to decide which credential store to read.
    const marker = join('cache', 'antigravity-keyring-unavailable')
    await copyPath(join(from, marker), join(target, marker), {
      preserveTimestamps: true,
      dereference: true
    }).catch(ignoreMissing)
  }
  return ['--gemini-dir', home, '--app-data-dir', appData]
}
