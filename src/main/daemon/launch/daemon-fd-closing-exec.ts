import { access, constants } from 'node:fs/promises'
import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  packagedLinuxProviderExecPath,
  resolveProviderExecPath
} from '../../provider-process/provider-exec-path'

export const FD_CLOSING_EXEC_ARGS = ['--exec-without-inherited-fds', '--'] as const

let missingLogged = false

function candidateLinuxFdClosingExecPath(): string | undefined {
  if (process.platform !== 'linux') {
    return undefined
  }
  try {
    return hasAppEnvironment()
      ? resolveProviderExecPath('linux')
      : process.resourcesPath
        ? packagedLinuxProviderExecPath()
        : undefined
  } catch {
    return undefined
  }
}

/**
 * Linux only: resolves `orca-provider-exec` when executable so children exec without inheriting
 * Electron/Chromium's non-CLOEXEC descriptors (profile files, shm, DRM, AppImage keepalive pipes).
 */
export async function resolveLinuxFdClosingExec(): Promise<string | undefined> {
  const path = candidateLinuxFdClosingExecPath()
  if (!path) {
    return undefined
  }
  try {
    await access(path, constants.X_OK)
    return path
  } catch {
    return undefined
  }
}

/**
 * Linux only: a detached daemon otherwise inherits main's Chromium IPC sockets, so after main
 * crashes its children never see it go and the orphaned backend keeps the next launch's lock.
 */
export async function resolveDaemonFdClosingExec(): Promise<string | undefined> {
  const path = candidateLinuxFdClosingExecPath()
  if (!path) {
    return undefined
  }
  try {
    await access(path, constants.X_OK)
    return path
  } catch {
    if (!missingLogged) {
      missingLogged = true
      console.warn(
        `[daemon] ${path} is missing; the daemon will inherit this process's descriptors`
      )
    }
    return undefined
  }
}

/** Drops NODE_CHANNEL_FD for non-IPC spawns so `--exec-without-inherited-fds` never rejects or keeps a stale fd. */
export function envWithoutNodeChannelFd<T extends NodeJS.ProcessEnv | undefined>(env: T): T {
  const source = env ?? process.env
  if (source.NODE_CHANNEL_FD === undefined) {
    return env
  }
  const copy = { ...source }
  delete copy.NODE_CHANNEL_FD
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Deleting one optional env key preserves Record<string, string> / ProcessEnv shape.
  return copy as T
}

export async function prepareLinuxFdClosingLaunch<T extends NodeJS.ProcessEnv | undefined>(
  prepare: () => Promise<{ program: string; args: readonly string[]; env: T; cwd: string }>
): Promise<{ program: string; args: readonly string[]; env: T; cwd: string }> {
  const [launch, fdClosingExec] = await Promise.all([prepare(), resolveLinuxFdClosingExec()])
  return fdClosingExec
    ? {
        program: fdClosingExec,
        args: [...FD_CLOSING_EXEC_ARGS, launch.program, ...launch.args],
        env: envWithoutNodeChannelFd(launch.env),
        cwd: launch.cwd
      }
    : {
        program: launch.program,
        args: launch.args,
        env: launch.env,
        cwd: launch.cwd
      }
}
