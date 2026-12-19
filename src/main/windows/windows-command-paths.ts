import { win32 } from 'node:path'
import {
  isBareWindowsExecutable,
  resolveWindowsPathExecutableIfPresent,
  resolveWindowsPathExecutableIfPresentAsync
} from '@orca/process-host/windows-path-executable'
import { windowsSystemRoot } from '@orca/process-host/windows-system-binary'

/** Absolute path because service-launched Electron can omit System32 from PATH.
 * Blank or relative roots would resolve System32 binaries against the cwd. */
export function getSystem32Dir(env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(windowsSystemRoot(env), 'System32')
}

export function getSystem32ExePath(exe: string, env: NodeJS.ProcessEnv = process.env): string {
  return win32.join(getSystem32Dir(env), exe)
}

export function getRegExePath(env: NodeJS.ProcessEnv = process.env): string {
  return getSystem32ExePath('reg.exe', env)
}

export function resolveWindowsCommand(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFile?: (filePath: string) => boolean
): string {
  if (platform !== 'win32') {
    return command
  }
  if (!isBareWindowsExecutable(command) || /\.[a-z0-9]+$/i.test(command)) {
    return command
  }
  // Delegate to resolveWindowsPathExecutableIfPresent so relative PATH entries, directories,
  // extensionless scripts, and unquoted/lowercase PATH vars are handled safely and cached.
  return (
    resolveWindowsPathExecutableIfPresent(command, env, platform, isFile) ??
    resolveWindowsPathExecutableIfPresent(`${command}.cmd`, env, platform, isFile) ??
    resolveWindowsPathExecutableIfPresent(`${command}.bat`, env, platform, isFile) ??
    command
  )
}

/** Async twin of `resolveWindowsCommand`: no sync fs stat on the main thread. */
export async function resolveWindowsCommandAsync(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  signal?: AbortSignal
): Promise<string> {
  if (platform !== 'win32') {
    return command
  }
  if (!isBareWindowsExecutable(command) || /\.[a-z0-9]+$/i.test(command)) {
    return command
  }
  return (
    (await resolveWindowsPathExecutableIfPresentAsync(command, env, platform, undefined, {
      signal
    })) ??
    (await resolveWindowsPathExecutableIfPresentAsync(`${command}.cmd`, env, platform, undefined, {
      signal
    })) ??
    (await resolveWindowsPathExecutableIfPresentAsync(`${command}.bat`, env, platform, undefined, {
      signal
    })) ??
    command
  )
}
