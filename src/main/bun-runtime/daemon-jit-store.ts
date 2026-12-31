import { access, readdir, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { compareAppVersions, isValidAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { DAEMON_JIT_RUNTIME_NAME } from '#shared/runtime/desktop-bun-aot-runtime'
import { normalizeTagToVersion } from '#shared/updater/release-channel'
import { readProcessCommandLine } from '../daemon/endpoint/identity/daemon-process-inspection'
import {
  describeMacDaemonCopy,
  getMacDaemonBundleRoot
} from '../daemon/executable-host/macos/macos-daemon-bundle'
import { prepareNodeStandbyCopy } from '../daemon/executable-host/macos/macos-daemon-bundle-preparation'
import { findReadyMacDaemonJitCopy } from '../daemon/executable-host/macos/macos-daemon-jit-copy'
import {
  installMacDaemonJitCopy,
  keptMacDaemonJitFolder,
  removeUnusedMacDaemonJitCopies
} from '../daemon/executable-host/macos/macos-daemon-jit-install'
import { releaseAssetPolicyChannelForAppVersion } from '../remote-policies/release-asset-policy-live-update'
import { findLiveDaemonPinnedBunAotVersions } from './bun-aot-runtime-prune'
import {
  daemonJitInstallPath,
  installDaemonJitRuntime,
  isCheckedDaemonJitRuntime,
  removeDaemonJitRuntime,
  type DaemonJitInstallOptions
} from './daemon-jit-download'
import {
  countUnfinishedCheck,
  forgetKeptDownload,
  keptDownloadIn,
  type KeptDownload
} from './daemon-jit-unfinished-check'

type StoreOptions = { userDataPath: string; appVersion: string }

/** The version's executable that passed every check on this computer, unchanged since. */
export async function findReadyDaemonJitRuntime(
  userDataPath: string,
  version: string
): Promise<string | null> {
  if (process.platform === 'darwin') {
    const copy = await findReadyMacDaemonJitCopy(getMacDaemonBundleRoot(userDataPath), version)
    return copy && describeMacDaemonCopy(copy, 'bun-jit').execPath
  }
  const installPath = daemonJitInstallPath(userDataPath, version)
  return (await isCheckedDaemonJitRuntime(installPath)) ? installPath : null
}

/** macOS needs a signed app bundle, so its privacy grants apply; elsewhere the file runs as it is. */
export function installDaemonJitVersion(
  userDataPath: string,
  options: DaemonJitInstallOptions
): Promise<{ downloadedBytes: number }> {
  return process.platform === 'darwin'
    ? installMacDaemonJitCopy(getMacDaemonBundleRoot(userDataPath), options)
    : installDaemonJitRuntime({
        ...options,
        installPath: daemonJitInstallPath(userDataPath, options.appVersion)
      })
}

const keptDaemonJit = (userDataPath: string, version: string): KeptDownload =>
  keptDownloadIn(keptMacDaemonJitFolder(getMacDaemonBundleRoot(userDataPath)), version)

export const countUnfinishedDaemonJitCheck = (
  userDataPath: string,
  version: string
): Promise<number> => countUnfinishedCheck(keptDaemonJit(userDataPath, version))

export const hasUnfinishedDaemonJitCheck = (
  userDataPath: string,
  version: string
): Promise<boolean> => isPresent(keptDaemonJit(userDataPath, version).checksPath)

export const forgetKeptDaemonJit = (userDataPath: string, version: string): Promise<void> =>
  forgetKeptDownload(keptDaemonJit(userDataPath, version))

/** Elsewhere the fallback runs from the app itself and needs no copy. */
export async function prepareDaemonJitFallback(
  { userDataPath, appVersion }: StoreOptions,
  signal: AbortSignal
): Promise<void> {
  if (process.platform === 'darwin') {
    await prepareNodeStandbyCopy(getMacDaemonBundleRoot(userDataPath), appVersion, signal)
  }
}

const isPresent = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

/** Deletes files nobody will start again, except one that a live daemon still runs from. */
export async function removeUnusedDaemonJitRuntimes(
  { userDataPath, appVersion }: StoreOptions,
  selection: 'on' | 'failed' | 'off'
): Promise<void> {
  if (process.platform === 'darwin') {
    await removeUnusedMacDaemonJitCopies(
      getMacDaemonBundleRoot(userDataPath),
      appVersion,
      selection
    )
    return
  }
  const current = normalizeTagToVersion(appVersion)
  // After an update the previous version's daemon kept its file; by now it has handed over.
  const isUnused = (version: string): boolean =>
    selection === 'on'
      ? compareAppVersions(version, current) < 0
      : selection === 'off' || version === current
  const root = dirname(dirname(daemonJitInstallPath(userDataPath, appVersion)))
  const channel = releaseAssetPolicyChannelForAppVersion(appVersion)
  const versions = await readdir(root).catch((): string[] => [])
  const candidates: string[] = []
  for (const version of versions) {
    const path = daemonJitInstallPath(userDataPath, version)
    if (
      isValidAppVersion(version) &&
      releaseAssetPolicyChannelForAppVersion(version) === channel &&
      isUnused(version) &&
      (await isPresent(path))
    ) {
      candidates.push(path)
    }
  }
  if (candidates.length === 0) {
    return
  }
  const { livePids, unsafeToPrune } = await findLiveDaemonPinnedBunAotVersions(userDataPath)
  const commands = await Promise.all(
    livePids.map((pid) => readProcessCommandLine(pid, process.platform).catch(() => null))
  )
  if (unsafeToPrune || commands.some((command) => !command)) {
    return
  }
  for (const path of candidates) {
    const inFolder = join(basename(dirname(path)), DAEMON_JIT_RUNTIME_NAME)
    if (!commands.some((command) => command?.includes(inFolder))) {
      await removeDaemonJitRuntime(path).catch(() => {})
      await rmdir(dirname(path)).catch(() => {})
    }
  }
}
