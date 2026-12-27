// Prefer an extracted generation: FUSE teardown cannot invalidate its mapped daemon pages.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { relativePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import { APPIMAGE_NODE_RUNTIME_SEGMENTS } from '../../../../shared/desktop-distribution/appimage/appimage-node-runtime'
import { ORCA_APP_RESOURCES_PATH_ENV } from '../../../../shared/runtime/desktop-bun-aot-runtime'
import { buildOrcaInternalChildArgs } from '../../../../shared/runtime/orcad-internal-child'
import { openAppImageRuntimeIdentity } from '../../../updater/linux-package/appimage-runtime-identity'
import {
  isAppImageExtractionComplete,
  resolveAppImageExtractedRoot
} from '../../../cli/appimage/appimage-extracted-root'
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

export type AppImageGenerationFallback =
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

/** Null outside validated AppImages; fallback reasons identify unavailable generation launches. */
export function resolveAppImageGenerationDaemonLaunch({
  entryPath,
  appVersion,
  environment = process.env,
  cacheRootPath
}: ResolveInput):
  | { launch: AppImageGenerationDaemonLaunch; generationRoot: string }
  | { fallback: AppImageGenerationFallback; generationRoot?: string }
  | null {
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
      !isAppImageExtractionComplete(root) ||
      !identity.descriptor.matchesCurrentStats()
    ) {
      return { fallback: 'no-extracted-copy', generationRoot: root?.rootPath }
    }
    const nodePath = join(root.rootPath, 'resources', ...APPIMAGE_NODE_RUNTIME_SEGMENTS)
    if (!existsSync(nodePath)) {
      return { fallback: 'no-bundled-node', generationRoot: root.rootPath }
    }
    const generationEntryPath = join(root.rootPath, entryPathInAppDir)
    if (!existsSync(generationEntryPath)) {
      return { fallback: 'no-daemon-entry', generationRoot: root.rootPath }
    }
    // Updates can replace the file at APPIMAGE before this launch resolves its extracted generation.
    if (readStampedVersion(join(generationEntryPath, '..', '..', 'package.json')) !== appVersion) {
      return { fallback: 'version-mismatch', generationRoot: root.rootPath }
    }
    return {
      launch: {
        generationRoot: root.rootPath,
        nodePath,
        entryPath: generationEntryPath,
        identityPath: join(identity.appImagePath, entryPathInAppDir)
      },
      generationRoot: root.rootPath
    }
  } finally {
    identity.descriptor.close()
  }
}

function readStampedVersion(packageJsonPath: string): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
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
  generation: ReturnType<typeof resolveAppImageGenerationDaemonLaunch>,
  hasOwnMount: boolean
): void {
  if (generation && 'fallback' in generation) {
    console.warn(
      `[daemon] AppImage daemon host fallback reason=${generation.fallback}: starting it on Electron, ${hasOwnMount ? 'from its own mount' : 'from the current mount'}`
    )
  }
}
