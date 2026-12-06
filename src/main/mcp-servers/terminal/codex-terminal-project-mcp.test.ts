import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { codexTerminalAncestorMcpNames } from './codex-terminal-project-mcp'

const trust = (path: string, level: 'trusted' | 'untrusted') =>
  `[projects.${JSON.stringify(path)}]\ntrust_level = "${level}"\n`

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

it('borrows linked-checkout trust only while Git metadata proves the registration', async () => {
  const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'codex-mcp-worktree-trust-')))
  try {
    const main = join(fixture, 'main')
    const common = join(main, '.git')
    const linked = join(fixture, 'linked')
    const admin = join(common, 'worktrees', 'linked')
    const cwd = join(linked, 'src')
    const home = join(fixture, 'codex-home')

    mkdirSync(cwd, { recursive: true })
    mkdirSync(admin, { recursive: true })
    mkdirSync(join(linked, '.codex'))
    mkdirSync(join(main, '.codex'))
    mkdirSync(home)

    writeFileSync(join(linked, '.git'), `gitdir: ${admin}\n`)
    writeFileSync(join(admin, 'gitdir'), `${join(linked, '.git')}\n`)
    writeFileSync(join(admin, 'commondir'), '../..\n')
    writeFileSync(
      join(linked, '.codex', 'config.toml'),
      '[mcp_servers.planer]\ncommand = "planer"\n'
    )
    writeFileSync(join(main, '.codex', 'config.toml'), '[mcp_servers.other]\ncommand = "other"\n')
    const config = join(home, 'config.toml')
    const mainTrust = trust(main, 'trusted')
    writeFileSync(config, mainTrust)
    const names = () => codexTerminalAncestorMcpNames(cwd, linked, { CODEX_HOME: home })

    expect(await names()).toEqual(['planer'])

    writeFileSync(config, mainTrust + trust(linked, 'untrusted'))
    expect(await names()).toEqual([])

    writeFileSync(config, mainTrust)
    const unregistered = join(fixture, 'unregistered')
    mkdirSync(unregistered)
    writeFileSync(join(admin, 'gitdir'), `${join(unregistered, '.git')}\n`)
    expect(await names()).toEqual([])

    writeFileSync(join(admin, 'gitdir'), `${join(linked, '.git')}\n`)
    writeFileSync(join(admin, 'commondir'), `${fixture}\n`)
    expect(await names()).toEqual([])
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
