import { chmod, copyFile, mkdir, mkdtemp, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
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
import { shareAntigravityInstallationId } from './antigravity-installation-id'
import {
  hasCrossProcessAntigravityCredentialSwitch,
  waitForAntigravityCredentialSwitchSettlement
} from './native-file-credential-switch-wait'
import { reconcileAbandonedAntigravityCredentialSwitch } from './native-file-credentials'
import { syncAgyUnifiedSessionFlag } from './agy-unified-session'
import {
  agyKeepsUnifiedLoginInFile,
  agyOwnLoginMarkerRule,
  copyAgyUnifiedLoginInto
} from './agy-unified-login'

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

async function copyBoundedRegularFile(source: string, destination: string): Promise<void> {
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
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

/** agy recovers interrupted turns on startup. Give probes the account's inputs but never its
 *  conversation store; a refresh of a copied file credential must not rewrite the live login. */
export async function agyDiscoveryHomeArgs(
  folder: string,
  sourceHome?: string,
  options?: { includeUserGatewayConfig?: boolean; env?: NodeJS.ProcessEnv }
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
        if (!isMissing(error)) {
          console.warn('[antigravity] user skills not linked into the discovery home:', error)
        }
      }
    }
    await copyFile(join(from, 'settings.json'), join(target, 'settings.json')).catch(ignoreMissing)
    await shareAntigravityInstallationId(from, target)
    const tokenSource = join(from, 'antigravity-oauth-token')
    await copyFile(tokenSource, join(target, 'antigravity-oauth-token')).catch(async (error) => {
      if (isMissing(error) && appData === 'antigravity-cli' && process.platform !== 'win32') {
        const settlement = await waitForAntigravityCredentialSwitchSettlement(tokenSource)
        if (settlement === 'pending') {
          const recovery = await reconcileAbandonedAntigravityCredentialSwitch(tokenSource)
          if (recovery.status !== 'reconciled') {
            throw new Error('Antigravity is switching accounts; try again in a moment.')
          }
        } else if (settlement !== 'settled') {
          throw new Error('Antigravity is switching accounts; try again in a moment.')
        }
        await copyFile(tokenSource, join(target, 'antigravity-oauth-token')).catch(
          async (retryError) => {
            if (
              isMissing(retryError) &&
              (await hasCrossProcessAntigravityCredentialSwitch(tokenSource))
            ) {
              throw new Error('Antigravity is switching accounts; try again in a moment.')
            }
            ignoreMissing(retryError)
          }
        )
        return
      }
      ignoreMissing(error)
    })
    // copyFile keeps the source's mode; a login copy is private whatever agy's file allowed.
    await chmod(join(target, 'antigravity-oauth-token'), 0o600).catch(ignoreMissing)
    // On a file-store host agy signs in from its unified token only with the session flag beside
    // it, and a flag without the token blocks sign-in, so both are copied or neither. Elsewhere agy
    // keeps its unified login in the OS store, so a unified file is stale and never copied, and the
    // flag (on a macOS keychain host it stands for the keychain's login) is synced from agy's own
    // home, or copied as an Orca home had it staged when the chat on it was prepared.
    const env = options?.env ?? process.env
    const ownHome = appData === 'antigravity-cli'
    const fileStore = await agyKeepsUnifiedLoginInFile(
      ownHome ? dirname(sourceHome) : homedir(),
      env
    )
    // From agy's own home a selected saved account's legacy login wins; an Orca home was staged so.
    await copyAgyUnifiedLoginInto(
      target,
      from,
      !fileStore
        ? ownHome
          ? 'skip'
          : 'alone'
        : ownHome
          ? await agyOwnLoginMarkerRule(dirname(sourceHome))
          : 'withToken',
      fileStore
    )
    if (ownHome) {
      await syncAgyUnifiedSessionFlag(target, dirname(sourceHome), true, env)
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
