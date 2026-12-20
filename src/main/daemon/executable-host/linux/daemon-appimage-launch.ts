// Launch APPIMAGE to give the daemon its own FUSE mount; the window's mount dies with its runtime.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { relativePathInsideRoot } from '../../../../shared/file-access/cross-platform-path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { resolveAppImageRuntimeIdentity } from '../../../updater/linux-package/appimage-runtime-identity'
import type { DurableDaemonScopeCommand } from '../../process-scopes/daemon-cgroup-scope'
import { envWithoutAppImageRuntime } from '../../../pty/shell-startup/appimage-terminal-env'
import { appImageHostBindingEnv } from '../../../pty/rust-pty-host/rust-pty-binary-path'

export type AppImageDaemonLaunch = {
  appImagePath: string
  /** Entry and app.asar paths relative to APPDIR, resolved again inside the child's own mount. */
  entryPathInAppDir: string
  appPathInAppDir: string
  appVersion: string
}

function decodeMountInfoPath(value: string): string {
  return value.replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8))
  )
}

export function isFuseMountPoint(mountInfo: string, mountPoint: string): boolean {
  return mountInfo.split('\n').some((line) => {
    const [mountFields, fsFields] = line.split(' - ')
    const point = mountFields?.split(' ')[4]
    return (
      point !== undefined &&
      decodeMountInfoPath(point) === mountPoint &&
      fsFields?.startsWith('fuse') === true
    )
  })
}

/**
 * Resolve the own-mount launch target plus the extracted generation binding it must pin. Null
 * outside FUSE AppImages: extract-and-run launches may share an extraction directory.
 */
export async function resolveAppImageDaemonLaunchWithBinding(
  entryPath: string
): Promise<{ appImage: AppImageDaemonLaunch | null; bindingEnv: Record<string, string> }> {
  const environment = getAppEnvironment()
  let appImage: AppImageDaemonLaunch | null = null
  const appDir = process.env.APPDIR
  if (appDir) {
    const entryPathInAppDir = relativePathInsideRoot(appDir, entryPath)
    const appPathInAppDir = relativePathInsideRoot(appDir, environment.getAppPath())
    if (entryPathInAppDir && appPathInAppDir) {
      // Defer synchronous identity reads until cheap path checks pass.
      const identity = resolveAppImageRuntimeIdentity()
      if (identity) {
        try {
          if (isFuseMountPoint(readFileSync('/proc/self/mountinfo', 'utf8'), appDir)) {
            appImage = {
              appImagePath: identity.appImagePath,
              entryPathInAppDir,
              appPathInAppDir,
              appVersion: environment.getVersion()
            }
          }
        } catch {
          // Unreadable mountinfo leaves the launch on the extract-and-run path.
        }
      }
    }
  }
  return { appImage, bindingEnv: await appImageHostBindingEnv(appImage ?? undefined) }
}

/** Use APPIMAGE plus the relative entry: random mount paths cannot identify surviving daemons. */
export function appImageDaemonIdentityPath(launch: AppImageDaemonLaunch): string {
  return join(launch.appImagePath, launch.entryPathInAppDir)
}

function buildBootstrap(launch: AppImageDaemonLaunch): string {
  const version = JSON.stringify(launch.appVersion)
  return [
    `const {join}=require('path')`,
    `const v=require(join(process.env.APPDIR,${JSON.stringify(launch.appPathInAppDir)},'package.json')).version`,
    // The file at APPIMAGE may already contain an updated release.
    `if(v!==${version}){console.error('[daemon] AppImage is '+v+', expected '+${version});process.exit(1)}`,
    `const e=join(process.env.APPDIR,${JSON.stringify(launch.entryPathInAppDir)})`,
    `process.argv.splice(1,0,e)`,
    `require(e)`
  ].join(';')
}

export function buildAppImageDaemonCommand(
  launch: AppImageDaemonLaunch,
  scriptArgs: string[],
  env: NodeJS.ProcessEnv
): DurableDaemonScopeCommand {
  // AppRun prepends the new mount but retains old PATH and loader entries unless scrubbed.
  const childEnv = envWithoutAppImageRuntime(env)
  return {
    command: launch.appImagePath,
    // Suppress AppRun's injected Node-incompatible flag by placing --no-sandbox after the script.
    args: ['-e', buildBootstrap(launch), '--', ...scriptArgs, '--no-sandbox'],
    env: childEnv
  }
}
