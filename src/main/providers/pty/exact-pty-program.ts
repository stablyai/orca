import { access, constants } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { PtyProgramLaunch } from '../../../shared/terminal/pty/launch/pty-program-launch'
import { resolveProviderExecPath } from '../../provider-process/provider-exec-path'

/**
 * The PTY process for an exact program. POSIX runs it through the packaged exec helper, which
 * execve()s that absolute file in place: no PATH search and no /bin/sh retry for a file the kernel
 * can't run. Windows starts the given file with CreateProcess, which has no such retry.
 */
export async function exactPtyProgram(
  program: PtyProgramLaunch,
  platform: NodeJS.Platform = process.platform
): Promise<PtyProgramLaunch> {
  if (platform === 'win32') {
    return program
  }
  if (typeof program.args === 'string' || !isAbsolute(program.file)) {
    throw new Error('pty_program_not_exact')
  }
  const helper = resolveProviderExecPath(platform)
  // Without the helper the exec can't be promised exact, so nothing starts.
  try {
    await access(helper, constants.X_OK)
  } catch {
    throw new Error('pty_program_exec_unavailable')
  }
  return {
    file: helper,
    args: ['--exec-exact', '--', program.file, ...program.args],
    launchedPaths: program.launchedPaths ?? [program.file, ...program.args]
  }
}
