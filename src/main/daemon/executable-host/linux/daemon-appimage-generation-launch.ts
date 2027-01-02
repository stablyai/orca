// Prefer an extracted generation: FUSE teardown cannot invalidate its mapped daemon pages.
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import { APPIMAGE_NODE_RUNTIME_SEGMENTS } from '#shared/desktop-distribution/appimage/appimage-node-runtime'
import { ORCA_APP_RESOURCES_PATH_ENV } from '#shared/runtime/desktop-bun-aot-runtime'
import { buildOrcaInternalChildArgs } from '#shared/runtime/orcad-internal-child'
import { hasPayloadLauncherAsync } from '../../../cli/appimage/appimage-extract-runner'
import { keepAppImageForProviderSpawn } from '../../../cli/appimage/appimage-extraction-pruning'
import { runningAppImageCopy } from '../../../cli/appimage/appimage-running-copy'
import { openAppImageRuntimeIdentity } from '../../../cli/appimage/appimage-runtime-identity'
import { resolveAppImageExtractedRoot } from '../../../cli/appimage/appimage-extracted-root'
import { envWithoutAppImageRuntime } from '../../../pty/shell-startup/appimage-terminal-env'
import type { DurableDaemonScopeCommand } from '../../process-scopes/daemon-cgroup-scope'

export type AppImageGenerationDaemonLaunch = {
  generationRoot: string
  nodePath: string
  entryPath: string
  /** Mount-independent identity shared with own-mount daemons. */
  identityPath: string
  /** Runs instead of the bundled Node, with the copy's resources. */
  bunRuntimePath?: string
}

type AppImageGenerationFallback =
  | 'no-extracted-copy'
  | 'no-bundled-node'
  | 'no-daemon-entry'
  | 'version-mismatch'

type ResolveInput = {
  entryPath: string
  appVersion: string
  environment?: NodeJS.ProcessEnv
  cacheRootPath?: string
}

type AppImageGenerationResolution =
  | { launch: AppImageGenerationDaemonLaunch; generationRoot: string }
  | { fallback: AppImageGenerationFallback; generationRoot?: string }

/** Null outside validated AppImages; fallback reasons identify unavailable generation launches. */
export async function resolveAppImageGenerationDaemonLaunch({
  entryPath,
  appVersion,
  environment = process.env,
  cacheRootPath
}: ResolveInput): Promise<AppImageGenerationResolution | null> {
  const appDir = environment.APPDIR
  const entryPathInAppDir = appDir ? relativePathInsideRoot(appDir, entryPath) : null
  if (!entryPathInAppDir) {
    return null
  }
  const identity = openAppImageRuntimeIdentity({ environment })
  if (!identity) {
    return null
  }
  try {
    const root = resolveAppImageExtractedRoot({
      appImagePath: identity.appImagePath,
      appImageDescriptor: identity.descriptor,
      cacheRootPath
    })
    if (
      !root ||
      !(await hasPayloadLauncherAsync(root.rootPath)) ||
      !identity.descriptor.matchesCurrentStats()
    ) {
      return { fallback: 'no-extracted-copy', generationRoot: root?.rootPath }
    }
    return await launchFromCopy(
      root.rootPath,
      entryPathInAppDir,
      join(identity.appImagePath, entryPathInAppDir),
      appVersion
    )
  } finally {
    identity.descriptor.close()
  }
}

/** The running app's own copy: the file at APPIMAGE may be replaced, moved or deleted by now. */
export async function resolveRunningCopyDaemonLaunch({
  entryPath,
  appVersion,
  environment = process.env
}: Omit<ResolveInput, 'cacheRootPath'>): Promise<AppImageGenerationResolution | null> {
  const { APPDIR: appDir, APPIMAGE: appImagePath } = environment
  const entryPathInAppDir = appDir ? relativePathInsideRoot(appDir, entryPath) : null
  if (!entryPathInAppDir || !appImagePath) {
    return null
  }
  try {
    const generationRoot = await runningAppImageCopy()
    if (!generationRoot || !(await hasPayloadLauncherAsync(generationRoot))) {
      return null
    }
    const identityPath = join(appImagePath, entryPathInAppDir)
    const resolved = await launchFromCopy(
      generationRoot,
      entryPathInAppDir,
      identityPath,
      appVersion
    )
    if ('fallback' in resolved) {
      return null
    }
    // This window's lease can end before the daemon holds its own.
    await keepAppImageForProviderSpawn(generationRoot)
    console.log(
      "[daemon] AppImage changed while Orca runs: starting the daemon from this build's copy"
    )
    return resolved
  } catch {
    return null
  }
}

async function launchFromCopy(
  generationRoot: string,
  entryPathInAppDir: string,
  identityPath: string,
  appVersion: string
): Promise<AppImageGenerationResolution> {
  const nodePath = join(generationRoot, 'resources', ...APPIMAGE_NODE_RUNTIME_SEGMENTS)
  if (!(await exists(nodePath))) {
    return { fallback: 'no-bundled-node', generationRoot }
  }
  const entryPath = join(generationRoot, entryPathInAppDir)
  if (!(await exists(entryPath))) {
    return { fallback: 'no-daemon-entry', generationRoot }
  }
  // Updates can replace the file at APPIMAGE before this launch resolves its extracted generation.
  if ((await readStampedVersion(join(entryPath, '..', '..', 'package.json'))) !== appVersion) {
    return { fallback: 'version-mismatch', generationRoot }
  }
  return { launch: { generationRoot, nodePath, entryPath, identityPath }, generationRoot }
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

async function readStampedVersion(packageJsonPath: string): Promise<string | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(packageJsonPath, 'utf8'))
    return typeof parsed === 'object' &&
      parsed !== null &&
      'version' in parsed &&
      typeof parsed.version === 'string'
      ? parsed.version
      : null
  } catch {
    return null
  }
}

export function buildAppImageGenerationDaemonCommand(
  launch: AppImageGenerationDaemonLaunch,
  scriptArgs: string[],
  env: NodeJS.ProcessEnv
): DurableDaemonScopeCommand {
  // Do not let the daemon or its terminals inherit paths into the window's FUSE mount.
  const childEnv = envWithoutAppImageRuntime(env)
  delete childEnv.ELECTRON_RUN_AS_NODE
  if (launch.bunRuntimePath) {
    const resourcesPath = join(launch.generationRoot, 'resources')
    return {
      command: launch.bunRuntimePath,
      args: buildOrcaInternalChildArgs('daemon-entry', scriptArgs),
      env: {
        ...childEnv,
        [ORCA_APP_RESOURCES_PATH_ENV]: resourcesPath,
        ORCA_TERMINAL_HOST_BIN: join(resourcesPath, 'bin', 'orca-terminal-host')
      }
    }
  }
  return { command: launch.nodePath, args: [launch.entryPath, ...scriptArgs], env: childEnv }
}

export function warnAppImageGenerationFallback(
  generation: AppImageGenerationResolution | null,
  hasOwnMount: boolean
): void {
  if (generation && 'fallback' in generation) {
    console.warn(
      `[daemon] AppImage daemon host fallback reason=${generation.fallback}: starting it on Electron, ${hasOwnMount ? 'from its own mount' : 'from the current mount'}`
    )
  }
}
