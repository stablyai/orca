import { resolveWindowsPathExecutableIfPresentAsync } from '@orca/process-host/windows-path-executable'
import { isWindowsBatchScript } from '../../../../shared/shell/launch/windows-batch-spawn'
import { resolveWindowsCommandAsync } from '../../../windows/windows-command-paths'
import { isMissingCommandBinaryError } from './exec-error'
import type { ResolvedCommand } from '../host-routing/wsl-command-resolution'
import { resolveCommandAsync } from '../host-routing/wsl-command-resolution-async'
import { execFileCapture } from './exec-file-capture'
import { spawnCommandCapture, type CommandExecOptions } from './spawn-command-capture'

function hasPathSeparator(command: string): boolean {
  return command.includes('/') || command.includes('\\')
}

function shouldRetryWindowsCommandShim(
  error: unknown,
  command: string,
  resolved: ResolvedCommand
): boolean {
  return (
    process.platform === 'win32' &&
    resolved.wsl === null &&
    isMissingCommandBinaryError(error) &&
    !hasPathSeparator(command) &&
    !/\.[A-Za-z0-9]+$/.test(command)
  )
}

/** WSL-aware execution for a fixed binary and argv; never pass shell fragments. */
export async function commandExecFileAsync(
  command: string,
  args: string[],
  options: CommandExecOptions = {}
): Promise<{ stdout: string; stderr: string }> {
  const { wslDistro, ...execOptions } = options
  const resolved = await resolveCommandAsync(command, args, options.cwd, wslDistro, {
    env: options.env
  })
  const windowsCommand =
    resolved.wsl === null ? await resolveWindowsCommandAsync(command, options.env) : resolved.binary
  const binary =
    resolved.wsl === null && windowsCommand === command ? resolved.binary : windowsCommand
  if (isWindowsBatchScript(binary)) {
    return spawnCommandCapture(binary, resolved.args, {
      ...execOptions,
      cwd: resolved.cwd
    })
  }
  try {
    const { stdout, stderr } = await execFileCapture(binary, resolved.args, {
      cwd: resolved.cwd,
      encoding: execOptions.encoding ?? 'utf-8',
      maxBuffer: execOptions.maxBuffer,
      timeout: execOptions.timeout,
      env: execOptions.env,
      signal: execOptions.signal
    })
    return { stdout: stdout as string, stderr: stderr as string }
  } catch (error) {
    // Retry only a shim that exists: cmd.exe would turn an absent one into exit 1 and hide the ENOENT.
    const shim = shouldRetryWindowsCommandShim(error, command, resolved)
      ? await resolveWindowsPathExecutableIfPresentAsync(`${command}.cmd`, options.env)
      : null
    if (shim !== null) {
      return spawnCommandCapture(shim, resolved.args, {
        ...execOptions,
        cwd: resolved.cwd
      })
    }
    throw error
  }
}
