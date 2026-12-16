import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWindowsRunnerScript } from './setup-runner-script-text'

/** cmd /c ends the command line at the first line break, so a multi-line script runs from a .cmd file like setup's runner. */
export async function resolveHookCommand(
  script: string,
  { failFast }: { failFast: boolean } = { failFast: true }
): Promise<{ command: string; cleanup?: () => Promise<void> }> {
  if (process.platform !== 'win32' || !/[\r\n]/.test(script)) {
    return { command: script }
  }
  const dir = await mkdtemp(join(tmpdir(), 'orca-hook-'))
  const cleanup = (): Promise<void> => rm(dir, { recursive: true, force: true }).catch(() => {})
  const runnerPath = join(dir, 'runner.cmd')
  try {
    await writeFile(runnerPath, buildWindowsRunnerScript(script, failFast), 'utf-8')
  } catch (error) {
    await cleanup()
    throw error
  }
  return { command: `"${runnerPath}"`, cleanup }
}
