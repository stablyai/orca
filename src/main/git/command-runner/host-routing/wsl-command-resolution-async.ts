import {
  isBareWindowsExecutable,
  resolveWindowsPathExecutableAsync
} from '@orca/process-host/windows-path-executable'
import { resolveCommand, type ResolvedCommand } from './wsl-command-resolution'

/** Async counterpart of `resolveCommand` that avoids main-thread sync PATH probing on Windows. */
export async function resolveCommandAsync(
  command: string,
  args: string[],
  cwd: string | undefined,
  wslDistroOverride?: string,
  options: Parameters<typeof resolveCommand>[4] = {}
): Promise<ResolvedCommand> {
  const resolved = resolveCommand(command, args, cwd, wslDistroOverride, {
    ...options,
    skipWindowsPathResolution: true
  })
  if (
    process.platform !== 'win32' ||
    resolved.wsl !== null ||
    options.skipWindowsPathResolution ||
    !isBareWindowsExecutable(resolved.binary)
  ) {
    return resolved
  }
  return {
    ...resolved,
    binary: await resolveWindowsPathExecutableAsync(resolved.binary, options.env)
  }
}
