import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DevcontainerSetup } from './devcontainer-setup'
import { buildPosixRunnerScript, buildWindowsRunnerScript } from './setup-runner-script-text'

/** Wraps fail-fast POSIX hooks with `set -e` and runs multi-line Windows scripts from a `.cmd` file (cmd /c ends at the first line break). */
export async function resolveHookCommand(
  script: string,
  { failFast, steps }: { failFast: boolean; steps?: DevcontainerSetup } = { failFast: true }
): Promise<{ command: string; cleanup?: () => Promise<void> }> {
  if (process.platform !== 'win32') {
    // Bash reports only the last line's code, which would hide an earlier failure from the removal gate.
    return { command: failFast ? buildPosixRunnerScript(script, steps) : script }
  }
  if (!/[\r\n]/.test(script)) {
    return { command: script }
  }
  const dir = await mkdtemp(join(tmpdir(), 'orca-hook-'))
  const cleanup = (): Promise<void> => rm(dir, { recursive: true, force: true }).catch(() => {})
  const runnerPath = join(dir, 'runner.cmd')
  try {
    await writeFile(runnerPath, buildWindowsRunnerScript(script, failFast, steps), 'utf-8')
  } catch (error) {
    await cleanup()
    throw error
  }
  return { command: `"${runnerPath}"`, cleanup }
}
