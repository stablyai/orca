import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { assertCodexProfileFileForLaunch } from './codex-profile-launch-check'

let home: string | undefined
let otherHome: string | undefined
afterEach(async () => {
  for (const dir of [home, otherHome]) {
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

// Another program's `-p` is not a Codex profile, so it must not refuse a launch that names none.
it.skipIf(process.platform === 'win32')(
  'checks only the profile the Codex command itself names',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-launch-'))
    const check = (launchCommand: string) =>
      assertCodexProfileFileForLaunch({
        launchCommand,
        selectedCodexHomePath: home!,
        env: {},
        shell: 'posix'
      })
    await expect(check('nix-shell -p codex --run codex')).resolves.toBeUndefined()
    await expect(check("codex '--profile' 'local'")).rejects.toThrow(
      /Codex profile "local" was not found/
    )
    await writeFile(join(home, 'local.config.toml'), 'model = "m"\n')
    await expect(check("codex '--profile' 'local'")).resolves.toBeUndefined()
  }
)

// The line is split as the shell that runs it splits it, or the Codex command is not found.
it.skipIf(process.platform === 'win32')(
  'finds the profile in a Git Bash or PowerShell line',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-launch-'))
    const check = (launchCommand: string, shell: AgentStartupShell) =>
      assertCodexProfileFileForLaunch({
        launchCommand,
        selectedCodexHomePath: home!,
        env: {},
        shell
      })
    const missing = /Codex profile "local" was not found/
    await expect(
      check('/c/Program\\ Files/Codex/codex.exe --profile local', 'posix')
    ).rejects.toThrow(missing)
    await expect(
      check("& 'C:\\Program Files\\Codex\\codex.exe' --profile local", 'powershell')
    ).rejects.toThrow(missing)
  }
)

it.skipIf(process.platform === 'win32')(
  'checks a profile in the CODEX_HOME that the command line sets',
  async () => {
    home = await mkdtemp(join(tmpdir(), 'codex-profile-launch-'))
    otherHome = await mkdtemp(join(tmpdir(), 'codex-profile-inline-'))
    await writeFile(join(otherHome, 'work.config.toml'), 'model = "m"\n')
    const check = (launchCommand: string) =>
      assertCodexProfileFileForLaunch({
        launchCommand,
        selectedCodexHomePath: home!,
        env: {},
        shell: 'posix'
      })
    await expect(check(`CODEX_HOME=${otherHome} codex --profile work`)).resolves.toBeUndefined()
    await expect(check('codex --profile work')).rejects.toThrow(
      /Codex profile "work" was not found/
    )
  }
)
