import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentOwnMcpConfig } from '../agent-own-mcp-server-names'

it('reserves only trusted parent servers that supply a transport', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'codex-mcp-')))
  try {
    const checkout = join(home, 'project')
    const pkg = join(checkout, 'pkg')
    const cwd = join(pkg, 'src')
    await mkdir(cwd, { recursive: true })
    await mkdir(join(checkout, '.git'))
    await writeFile(join(checkout, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(
      join(home, 'config.toml'),
      `[projects.${JSON.stringify(checkout)}]
trust_level = "trusted"
[projects.${JSON.stringify(pkg)}]
trust_level = "untrusted"
`
    )
    await mkdir(join(checkout, '.codex'))
    await writeFile(
      join(checkout, '.codex', 'config.toml'),
      '[mcp_servers.local]\ncommand = "test-server"\n[mcp_servers.remote]\nenabled = true\n'
    )
    await mkdir(join(pkg, '.codex'))
    await writeFile(join(pkg, '.codex', 'config.toml'), '[mcp_servers.shadow]\ncommand = "other"\n')
    const config = await agentOwnMcpConfig('codex', { CODEX_HOME: home }, cwd, checkout)
    expect(config.names).toEqual(['local'])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
