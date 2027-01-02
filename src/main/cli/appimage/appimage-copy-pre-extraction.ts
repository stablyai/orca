// Prepare daemon copies in the background so a disappearing FUSE mount cannot sever them.
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { openAppImageDescriptor, type AppImageDescriptor } from './appimage-descriptor'
import {
  openAppImageRuntimeIdentity,
  resolveAppImageRuntimeIdentity
} from './appimage-runtime-identity'
import {
  isAppImageExtractionComplete,
  resolveAppImageCacheRootPath,
  resolveAppImageExtractedRoot,
  runAppImageExtract,
  stageAppImageExtractedRoot,
  type AppImageExtractRunner
} from './appimage-extracted-root'
import { pruneAppImageExtractedRoots } from './appimage-extraction-pruning'
import { leaseAppImageGenerationForCurrentProcess } from './appimage-generation-lease'
import { APPIMAGE_COPY_DAEMON_WAIT_MS, rememberRunningAppImageCopy } from './appimage-running-copy'
import { withAppImageRegistrationLock } from './appimage-registration-lock'
import { probeAppImageCache, type AppImageCacheRefusal } from './appimage-serve-preparation'
import { errorMessage } from '#shared/errors/error-message'
import type { AppImageCopyProblem } from '#shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'

// Why `nice` alone: without an explicit I/O class, Linux derives a best-effort I/O priority from it.
const NICE_PROGRAM_PATHS = ['/usr/bin/nice', '/bin/nice'] as const
// electron-updater keeps a custom AppImage name unless it carries a version (AppImageUpdater.doInstall).
const VERSIONED_NAME = /\d+\.\d+\.\d+/
const GENERATION_EXECUTABLE_NAME = 'orca-ide'

type AppImageCopyPreExtractionOptions = {
  /** The running AppImage; defaults to this process's validated one. */
  appImagePath?: string
  cacheRootPath?: string
  runExtract?: AppImageExtractRunner
  probeCache?: (cacheRootPath: string, appImagePath: string) => Promise<AppImageCacheRefusal | null>
  log?: (line: string) => void
  onProblem?: (problem: AppImageCopyProblem) => void
}

let currentCopy: Promise<boolean> | null = null
let currentCopyProblem: AppImageCopyProblem | null = null
let updateCopy: Promise<boolean> | null = null

/** Why this launch's copy isn't finished; null when none was started. */
export const getAppImageCopyProblem = (): AppImageCopyProblem | null => currentCopyProblem

const runAppImageExtractInBackground: AppImageExtractRunner = (
  appImagePath,
  cwd,
  timeoutMs,
  appImageFd,
  signal
) =>
  runAppImageExtract(
    appImagePath,
    cwd,
    timeoutMs,
    NICE_PROGRAM_PATHS.find(existsSync),
    appImageFd,
    signal
  )

/** At launch: unpack this AppImage's copy when there is none yet. Null when nothing needs doing. */
export function startAppImageCopyPreExtraction(
  options: AppImageCopyPreExtractionOptions = {}
): Promise<boolean> | null {
  if (currentCopy) {
    return currentCopy
  }
  const runtimeIdentity = options.appImagePath ? null : openAppImageRuntimeIdentity()
  const appImagePath = options.appImagePath ?? runtimeIdentity?.appImagePath
  if (!appImagePath) {
    runtimeIdentity?.descriptor.close()
    return null
  }
  const descriptor = runtimeIdentity?.descriptor ?? openAppImageDescriptor(appImagePath)
  if (!descriptor) {
    runtimeIdentity?.descriptor.close()
    return null
  }
  const boundOptions = { ...options, appImagePath, appImageDescriptor: descriptor }
  const root = resolveAppImageExtractedRoot(boundOptions)
  if (!root) {
    descriptor.close()
    return null
  }
  if (isAppImageExtractionComplete(root) && descriptor.matchesCurrentStats()) {
    descriptor.close()
    void rememberRunningAppImageCopy(root.rootPath).then(() =>
      pruneIdleGenerations(root.rootPath, { ...options, appImagePath })
    )
    return null
  }
  currentCopyProblem = 'too_slow'
  currentCopy = preExtract(
    { ...boundOptions, onProblem: (problem) => (currentCopyProblem = problem) },
    'this AppImage'
  ).finally(() => descriptor.close())
  // The lease and pruning need the same lock. Keep slow cleanup off the launch path.
  void rememberRunningAppImageCopy(root.rootPath, currentCopy).then(async () => {
    if (await currentCopy) {
      await pruneIdleGenerations(root.rootPath, { ...options, appImagePath })
    }
  })
  return currentCopy
}

/** True when this launch's copy finished within `timeoutMs`; false at once when none is running. */
export async function waitForAppImageCopyPreExtraction(
  timeoutMs = APPIMAGE_COPY_DAEMON_WAIT_MS
): Promise<boolean> {
  return currentCopy ? settledWithin(currentCopy, timeoutMs) : false
}

/** The unpack that a restart into the update should give time to finish. */
export function rememberAppImageUpdateCopy(copy: Promise<boolean>): void {
  updateCopy = copy.catch(() => false)
}

/** Before a restart into the update: gives its copy time to finish. Never rejects. */
export async function waitForAppImageUpdateCopy(timeoutMs: number): Promise<void> {
  if (updateCopy) {
    await settledWithin(updateCopy, timeoutMs)
  }
}

async function settledWithin(copy: Promise<boolean>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs)
    timer.unref?.()
  })
  try {
    return await Promise.race([copy, timedOut])
  } finally {
    clearTimeout(timer)
  }
}

/** At `update-downloaded`: unpack the downloaded AppImage into the copy its install will run from. */
export async function preExtractDownloadedAppImageUpdate(
  downloadedFile: unknown,
  /** Whether a path is electron-updater's own verified download; injected to keep Electron out. */
  isUpdateDownload: (filePath: string) => Promise<boolean>,
  options: AppImageCopyPreExtractionOptions = {}
): Promise<boolean> {
  const appImagePath = options.appImagePath ?? resolveAppImageRuntimeIdentity()?.appImagePath
  if (!appImagePath || typeof downloadedFile !== 'string' || !isAbsolute(downloadedFile)) {
    return false
  }
  const log = options.log ?? ((line: string) => console.log(line))
  const downloadDescriptor = openAppImageDescriptor(downloadedFile)
  if (!downloadDescriptor) {
    return false
  }
  try {
    // Extraction executes the file; accept only electron-updater's verified download.
    if (!(await isUpdateDownload(downloadedFile)) || !downloadDescriptor.matchesCurrentStats()) {
      return false
    }
    const installedAppImagePath = predictInstalledAppImagePath(appImagePath, downloadedFile)
    // Why: the updater's `mv` keeps the file identity that keys the copy only within one filesystem.
    if (
      downloadDescriptor.snapshot.dev !== BigInt((await stat(dirname(installedAppImagePath))).dev)
    ) {
      log('[appimage-copy] Not unpacking the update: it installs onto another filesystem')
      return false
    }
    return await preExtract(
      {
        ...options,
        appImagePath: downloadedFile,
        appImageDescriptor: downloadDescriptor,
        installedAppImagePath
      },
      `the update ${basename(downloadedFile)}`
    )
  } catch (error) {
    log(`[appimage-copy] Not unpacking the update: ${errorMessage(error)}`)
    return false
  } finally {
    downloadDescriptor.close()
  }
}

function predictInstalledAppImagePath(appImagePath: string, downloadedFile: string): string {
  const currentName = basename(appImagePath)
  return basename(downloadedFile) === currentName || !VERSIONED_NAME.test(currentName)
    ? appImagePath
    : join(dirname(appImagePath), basename(downloadedFile))
}

async function preExtract(
  options: AppImageCopyPreExtractionOptions & {
    appImagePath: string
    appImageDescriptor?: AppImageDescriptor
    installedAppImagePath?: string
  },
  subject: string
): Promise<boolean> {
  const log = options.log ?? ((line: string) => console.log(line))
  const cacheRootPath = resolveAppImageCacheRootPath(options)
  try {
    const refusal = options.probeCache
      ? await options.probeCache(cacheRootPath, options.appImagePath)
      : await probeAppImageCache(cacheRootPath, options.appImagePath, options.appImageDescriptor)
    if (refusal) {
      log(`[appimage-copy] Not unpacking ${subject}: ${refusal.text}`)
      options.onProblem?.(refusal.problem)
      return false
    }
    const startedAt = Date.now()
    log(`[appimage-copy] Unpacking ${subject} in the background into ${cacheRootPath}`)
    const root = await withAppImageRegistrationLock(cacheRootPath, () =>
      stageAppImageExtractedRoot({
        ...options,
        runExtract: options.runExtract ?? runAppImageExtractInBackground
      })
    )
    if (!root) {
      log(`[appimage-copy] Could not unpack ${subject}; terminal daemons keep the mount fallback`)
      options.onProblem?.('other')
      return false
    }
    if (options.installedAppImagePath) {
      // This window's lease protects the unused update copy from pruning until installation.
      await leaseAppImageGenerationForCurrentProcess({
        execPath: join(root.rootPath, GENERATION_EXECUTABLE_NAME)
      })
    }
    log(`[appimage-copy] Unpacked ${subject} in ${Math.round((Date.now() - startedAt) / 1000)}s`)
    return true
  } catch (error) {
    log(`[appimage-copy] Could not unpack ${subject}: ${errorMessage(error)}`)
    options.onProblem?.('other')
    return false
  }
}

/** Without this, a desktop that never registers the CLI keeps every release's copy it unpacked. */
async function pruneIdleGenerations(
  keepRootPath: string,
  options: AppImageCopyPreExtractionOptions & { appImagePath: string }
): Promise<void> {
  const log = options.log ?? ((line: string) => console.log(line))
  try {
    await withAppImageRegistrationLock(resolveAppImageCacheRootPath(options), () =>
      pruneAppImageExtractedRoots(keepRootPath)
    )
  } catch (error) {
    log(`[appimage-copy] Could not prune older AppImage copies: ${errorMessage(error)}`)
  }
}
