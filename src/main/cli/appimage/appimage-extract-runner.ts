import { lstat, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { APPIMAGE_SOURCE_RECORD_NAME } from '../../../shared/desktop-distribution/appimage/appimage-cache-identity'
import {
  openAppImageDescriptor,
  type AppImageDescriptor
} from '../../updater/linux-package/appimage-descriptor'
import {
  openAppImageRuntimeIdentity,
  type AppImageRuntimeIdentityInput
} from '../../updater/linux-package/appimage-runtime-identity'
import { LINUX_CLI_COMMAND_NAME } from '../packaged-assets/bundled-cli-launcher-path'
import { removeExtractedAppImagePayload } from './appimage-payload-removal'

const EXTRACT_FD_PATH = '/proc/self/fd/3'

export type AppImageExtractRunner = (
  appImagePath: string,
  cwd: string,
  timeoutMs: number,
  appImageFd?: number,
  signal?: AbortSignal
) => Promise<void>

export type AppImageExtractedRoot = {
  rootPath: string
  payloadLauncherPath: string
  stableLauncherPath: string
}

export type AppImageExtractionOptions = {
  appImagePath: string
  /** Retained no-follow descriptor from runtime validation; avoids re-opening the pathname. */
  appImageDescriptor?: AppImageDescriptor
  /** When set, validate and bind to the running AppImage via O_NOFOLLOW instead of opening appImagePath directly. */
  runtimeIdentity?: AppImageRuntimeIdentityInput
  /** Where the AppImage will run from once installed, when that is not `appImagePath` yet. */
  installedAppImagePath?: string
  cacheRootPath?: string
  runExtract?: AppImageExtractRunner
  /** Absolute time (ms) by which every extraction attempt must have finished. */
  deadlineAt?: number
  signal?: AbortSignal
}

export function remainingAppImageExtractionMs(
  deadlineAt: number | undefined,
  timeoutMs: number
): number {
  return deadlineAt === undefined ? timeoutMs : Math.min(timeoutMs, deadlineAt - Date.now())
}

export function acquireAppImageExtractionDescriptor(options: {
  appImagePath: string
  appImageDescriptor?: AppImageDescriptor
  runtimeIdentity?: AppImageRuntimeIdentityInput
}): { descriptor: AppImageDescriptor; owned: boolean } | null {
  if (options.appImageDescriptor) {
    return { descriptor: options.appImageDescriptor, owned: false }
  }
  if (options.runtimeIdentity) {
    const opened = openAppImageRuntimeIdentity(options.runtimeIdentity)
    if (!opened) {
      return null
    }
    if (opened.appImagePath !== options.appImagePath) {
      opened.descriptor.close()
      return null
    }
    return { descriptor: opened.descriptor, owned: true }
  }
  const descriptor = openAppImageDescriptor(options.appImagePath)
  return descriptor ? { descriptor, owned: true } : null
}

export async function hasPayloadLauncherAsync(rootPath: string): Promise<boolean> {
  try {
    const stats = await lstat(join(rootPath, 'resources', 'bin', LINUX_CLI_COMMAND_NAME))
    return stats.isFile() && (stats.mode & 0o111) !== 0
  } catch {
    return false
  }
}

export async function publishExtractedRoot(
  extractedPath: string,
  rootPath: string
): Promise<boolean> {
  if ((await renameRoot(extractedPath, rootPath)) || (await hasPayloadLauncherAsync(rootPath))) {
    return true
  }

  // Claim the destination atomically so a raced complete winner can be restored.
  const displacedPath = `${extractedPath}.displaced`
  if (!(await renameRoot(rootPath, displacedPath))) {
    return (await renameRoot(extractedPath, rootPath)) || (await hasPayloadLauncherAsync(rootPath))
  }
  if (await hasPayloadLauncherAsync(displacedPath)) {
    return (await renameRoot(displacedPath, rootPath)) || (await hasPayloadLauncherAsync(rootPath))
  }
  await removeExtractedAppImagePayload(displacedPath)
  return (await renameRoot(extractedPath, rootPath)) || (await hasPayloadLauncherAsync(rootPath))
}

/** Names the AppImage a namespace came from, so a server running from it notices that file being replaced. */
export async function recordAppImageSource(
  namespacePath: string,
  appImagePath: string
): Promise<void> {
  const recordPath = join(namespacePath, APPIMAGE_SOURCE_RECORD_NAME)
  const temporaryPath = `${recordPath}.${process.pid}.tmp`
  try {
    await writeFile(temporaryPath, appImagePath, { mode: 0o600 })
    await rename(temporaryPath, recordPath)
  } catch {
    // Best effort: without it a server only misses an in-place AppImage swap, as before.
    await rm(temporaryPath, { force: true }).catch(() => {})
  }
}

async function renameRoot(sourcePath: string, destinationPath: string): Promise<boolean> {
  try {
    await rename(sourcePath, destinationPath)
    return true
  } catch {
    return false
  }
}

export const runAppImageExtractFromDescriptor: AppImageExtractRunner = (
  appImagePath,
  cwd,
  timeoutMs,
  appImageFd,
  signal
) => runAppImageExtract(appImagePath, cwd, timeoutMs, undefined, appImageFd, signal)

/** `niceProgram` runs the extraction under `nice -n 19`. */
export async function runAppImageExtract(
  appImagePath: string,
  cwd: string,
  timeoutMs: number,
  niceProgram?: string,
  appImageFd?: number,
  signal?: AbortSignal
): Promise<void> {
  const ownedDescriptor =
    appImageFd === undefined && process.platform === 'linux'
      ? openAppImageDescriptor(appImagePath)
      : null
  if (appImageFd === undefined && process.platform === 'linux' && !ownedDescriptor) {
    throw new Error(`AppImage at ${appImagePath} could not be opened without following symlinks.`)
  }
  const fd = appImageFd ?? ownedDescriptor?.fd
  try {
    const target = fd !== undefined && process.platform === 'linux' ? EXTRACT_FD_PATH : appImagePath
    const result = await runProcess({
      program: niceProgram ?? target,
      args: niceProgram ? ['-n', '19', target, '--appimage-extract'] : ['--appimage-extract'],
      cwd,
      timeoutMs,
      signal,
      maxOutputBytes: 1024 * 1024,
      ...(fd !== undefined && process.platform === 'linux'
        ? { stdio: ['pipe', 'pipe', 'pipe', fd] }
        : {}),
      terminationBarrier: true
    })
    if (signal?.aborted) {
      throw new Error('AppImage extraction aborted.')
    }
    if (result.timedOut) {
      throw new Error('AppImage extraction timed out.')
    }
    if (result.code !== 0) {
      throw new Error(
        result.stderr.trim() || `AppImage extraction exited ${result.code ?? 'early'}.`
      )
    }
  } finally {
    ownedDescriptor?.close()
  }
}
