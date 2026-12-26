import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import type { AgentStartupShell } from '../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveVibeTerminalCatalogCommand } from './vibe-terminal-catalog-command'

it('resolves literal catalog paths while refusing shell expressions that spell those same paths', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-vibe-catalog-'))
  const dir = join(cwd, 'literal$dir')
  const ext = process.platform === 'win32' ? '.exe' : ''
  const program = `./literal$dir/vibe${ext}`
  const command = join(dir, `vibe-app-server${ext}`)
  const probe = (shell: AgentStartupShell, override: string) =>
    resolveVibeTerminalCatalogCommand({ shell, override, cwd, accountEnv: { PATHEXT: '.EXE' } })
  try {
    await mkdir(dir)
    await writeFile(join(dir, `vibe${ext}`), '', { mode: 0o755 })
    await writeFile(command, '', { mode: 0o755 })
    await expect(probe('posix', `VIBE_HOME='home$dir' '${program}'`)).resolves.toMatchObject({
      command,
      env: { VIBE_HOME: 'home$dir' }
    })
    await expect(probe('powershell', `& '${program}'`)).resolves.toMatchObject({ command })
    await expect(probe('cmd', `"${program}"`)).resolves.toMatchObject({ command })
    await expect(probe('posix', `"${program}"`)).rejects.toMatchObject({
      code: 'capability_unsupported'
    })
    await expect(probe('powershell', `& "${program}"`)).rejects.toMatchObject({
      code: 'capability_unsupported'
    })
    await expect(probe('cmd', '"./%dir%/vibe"')).rejects.toMatchObject({
      code: 'capability_unsupported'
    })
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
})
