import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { codexTerminalAncestorMcpNames } from './codex-terminal-project-mcp'

it('reserves MCP names in trusted ancestor configs of the current checkout', async () => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'codex-mcp-layers-')))
  try {
    const repo = join(fixture, 'repo')
    const intermediate = join(repo, 'pkg')
    const cwd = join(intermediate, 'src')
    const home = join(fixture, 'codex-home')
    mkdirSync(cwd, { recursive: true })
    mkdirSync(home)

    const write = (file: string, text: string) => {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, text)
    }
    const trust = (path: string, level: 'trusted' | 'untrusted') =>
      `[projects.${JSON.stringify(path)}]\ntrust_level = "${level}"\n`
    const config = join(home, 'config.toml')
    write(config, trust(repo, 'trusted') + trust(intermediate, 'untrusted'))
    write(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    write(join(repo, '.codex', 'config.toml'), '[mcp_servers.planer]\ncommand = "planer"\n')
    write(join(intermediate, '.codex', 'config.toml'), '[mcp_servers.hidden]\ncommand = "hidden"\n')
    write(join(fixture, '.codex', 'config.toml'), '[mcp_servers.outside]\ncommand = "outside"\n')

    const env = { CODEX_HOME: home }
    expect(await codexTerminalAncestorMcpNames(cwd, repo, env)).toEqual(['planer'])
    expect(await codexTerminalAncestorMcpNames(cwd, intermediate, env)).toEqual([])
    expect(await codexTerminalAncestorMcpNames(repo, repo, env)).toEqual([])

    write(config, `project_root_markers = []\n${trust(repo, 'trusted')}`)
    expect(await codexTerminalAncestorMcpNames(cwd, repo, env)).toEqual([])
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
