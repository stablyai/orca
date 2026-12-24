import { win32 } from 'node:path'
import {
  isBareWindowsExecutable,
  resolveWindowsPathExecutableIfPresent,
  resolveWindowsPathExecutableIfPresentAsync,
  STALLED_PROBE_WAIT_MS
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

export async function resolveWindowsCommandAsync(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFile?: (filePath: string) => Promise<boolean>
): Promise<string> {
  if (platform !== 'win32') {
    return command
  }
  if (!isBareWindowsExecutable(command) || /\.[a-z0-9]+$/i.test(command)) {
    return command
  }
  const names = [command, `${command}.cmd`, `${command}.bat`]
  for (const name of names) {
    const resolved = await resolveWindowsPathExecutableIfPresentAsync(name, env, platform, isFile)
    if (resolved !== null) {
      return resolved
    }
  }
  // Wait for a stalled PATH directory only once no healthy one has any of these names.
  for (const name of names) {
    const resolved = await resolveWindowsPathExecutableIfPresentAsync(name, env, platform, isFile, {
      stalledWaitMs: STALLED_PROBE_WAIT_MS
    })
    if (resolved !== null) {
      return resolved
    }
  }
  return command
}
