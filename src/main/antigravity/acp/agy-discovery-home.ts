import { chmod, copyFile, mkdir, mkdtemp, stat, symlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { copyPath } from '#shared/copy-path'
import {
  fileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import {
  ensureOwnedTempStagingRoot,
  removeOwnedDirectory,
  sweepExpiredOwnedDirectories
} from '../../filesystem/owned-temp-staging-root'
import { inspectProcessSignal } from '../../daemon/endpoint/identity/daemon-process-inspection'
import { ANTIGRAVITY_ACP_HOME } from '#shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from '../orca-home/antigravity-cli-settings'
import { shareAntigravityInstallationId } from '../orca-home/antigravity-installation-id'
import {
  hasCrossProcessAntigravityCredentialSwitch,
  waitForAntigravityCredentialSwitchSettlement
} from '../credentials/native-file-credential-switch-wait'
import {
  antigravityUsesFileStoreAsync,
  reconcileAbandonedAntigravityCredentialSwitch
} from '../credentials/native-file-credentials'
import {
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  antigravityTokenFileForSlot,
  resolveActiveAntigravitySlot,
  writeUnifiedSessionFlag
} from '../credentials/native-credential-slot'
import { resolveAgyCopySlot } from '../login/agy-login-copy-slot'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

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

function ignoreMissing(error: unknown): void {
  if (!isDefinitiveAbsence(error)) {
    throw error
  }
}

async function copyBoundedRegularFile(source: string, destination: string): Promise<void> {
  const opened = await openLocalRegularFile(source).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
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
    includeUserGatewayConfig?: boolean
    env?: NodeJS.ProcessEnv
    /** Whose `~/.gemini` holds a keyring host's unified flag when `sourceHome` is an Orca home. */
    userHome?: string
  }
): Promise<string[]> {
  const home = join(folder, 'agy-home')
  const appData =
    !sourceHome || basename(sourceHome) === '.gemini' ? 'antigravity-cli' : ANTIGRAVITY_ACP_HOME
  const target = join(home, appData)
  await mkdir(target, { recursive: true, mode: 0o700 })
  // agy writes migration markers and configuration here even during discovery.
  await mkdir(join(home, 'config'), { mode: 0o700 })
  if (sourceHome) {
    const from = join(sourceHome, appData)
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
        if (!isDefinitiveAbsence(error)) {
          console.warn('[antigravity] user skills not linked into the discovery home:', error)
        }
      }
    }
    await copyFile(join(from, 'settings.json'), join(target, 'settings.json')).catch(ignoreMissing)
    await shareAntigravityInstallationId(from, target)
    const env = options?.env ?? process.env
    const keyringBypassed = await antigravityUsesFileStoreAsync(env)
    const location = {
      userHome: options?.userHome ?? dirname(sourceHome),
      appDataDir: from,
      keyringBypassed,
      env
    }
    const copySlot = await resolveAgyCopySlot({ ...location, forDiscovery: true })
    // A locked keyring leaves the fallback unknown; the probe still answers from agy's own slot.
    const slot =
      copySlot.slot === 'unreadable' ? await resolveActiveAntigravitySlot(location) : copySlot.slot
    if (slot === 'unreadable') {
      throw new Error("Antigravity's login could not be read; try again in a moment.")
    }
    const needsFlag =
      copySlot.slot === 'unreadable' ? slot === 'unified' && keyringBypassed : copySlot.needsFlag
    const tokenName = antigravityTokenFileForSlot(slot)
    const tokenSource = join(from, tokenName)
    const tokenCopy = join(target, tokenName)
    // copyFile keeps the source's mode, which agy may have left wider than private.
    const copyToken = () =>
      copyFile(tokenSource, tokenCopy)
        .then(() => (process.platform === 'win32' ? undefined : chmod(tokenCopy, 0o600)))
        .then(() => true)
    const copied = await copyToken().catch(async (error) => {
      if (
        isDefinitiveAbsence(error) &&
        appData === 'antigravity-cli' &&
        process.platform !== 'win32'
      ) {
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
            isDefinitiveAbsence(retryError) &&
            (await hasCrossProcessAntigravityCredentialSwitch(tokenSource))
          ) {
            throw new Error(SWITCHING)
          }
          ignoreMissing(retryError)
          return false
        })
      }
      ignoreMissing(error)
      return false
    })
    // While its keyring works, a host keeps its flag outside agy's app data.
    if (copied && needsFlag) {
      await writeUnifiedSessionFlag(join(target, ANTIGRAVITY_UNIFIED_SESSION_FILE))
    }
    // Copy gateway config for personal homes (defaulting to ~/.gemini unless callers explicitly opt in/out).
    const includeGateway = options?.includeUserGatewayConfig ?? basename(sourceHome) === '.gemini'
    if (includeGateway) {
      await copyBoundedRegularFile(
        join(sourceHome, 'config', 'config.json'),
        join(home, 'config', 'config.json')
      )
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

/** A private HOME whose `.gemini` is the same login/config view as the session probe. */
export async function prepareAgyInstalledModelsHome(
  folder: string,
  sourceHome: string | undefined,
  options?: Parameters<typeof agyDiscoveryHomeArgs>[2]
): Promise<void> {
  await agyDiscoveryHomeArgs(folder, sourceHome, options)
  const home = join(folder, 'agy-home')
  const appData =
    !sourceHome || basename(sourceHome) === '.gemini' ? 'antigravity-cli' : ANTIGRAVITY_ACP_HOME
  if (appData !== 'antigravity-cli') {
    await symlink(
      join(home, appData),
      join(home, 'antigravity-cli'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
  }
  await symlink(home, join(folder, '.gemini'), process.platform === 'win32' ? 'junction' : 'dir')
}
