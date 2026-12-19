import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentMcpServerMergeKey } from '../../../shared/mcp/agent-mcp-config-entry'
import {
  readAgentConfigText,
  removeAgentConfigIfUnchanged,
  writeAgentConfigIfUnchanged
} from './agent-config-file-write'
import { discoverAgentMcpServers } from './agent-mcp-config-read'
import { AgentMcpConfigEditError, removeAgentMcpServerEntries } from './agent-mcp-config-removal'

// `save` runs once, just before anything is published at `at` (a rename, a link or a copy).
type Race = { at: string | null; save: () => void; noLinks: boolean }
const race = vi.hoisted((): Race => ({ at: null, save: () => {}, noLinks: false }))
const beforePublishTo = (destination: unknown): void => {
  if (destination === race.at) {
    race.at = null
    race.save()
  }
}

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    rename: async (source: string, destination: string) => {
      beforePublishTo(destination)
      return actual.rename(source, destination)
    },
    link: async (source: string, destination: string) => {
      if (race.noLinks) {
        throw Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' })
      }
      beforePublishTo(destination)
      return actual.link(source, destination)
    },
    copyFile: async (source: string, destination: string, mode?: number) => {
      beforePublishTo(destination)
      return actual.copyFile(source, destination, mode)
    }
  }
})

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-mcp-publish-race-'))
})

afterEach(() => {
  race.at = null
  race.noLinks = false
  rmSync(home, { recursive: true, force: true })
})

async function codexGithub(): Promise<{
  config: string
  server: string
  remove: () => Promise<string[]>
}> {
  const config = join(home, '.codex', 'config.toml')
  mkdirSync(join(home, '.codex'))
  const server = '[mcp_servers.github]\nurl = "https://api.githubcopilot.com/mcp/"\n'
  writeFileSync(config, `model = "before"\n\n${server}`)
  const found = await discoverAgentMcpServers(
    { homeDir: home, env: {}, platform: 'darwin' },
    () => false
  )
  const github = found.find((row) => row.server.name === 'github')!
  const remove = () =>
    removeAgentMcpServerEntries(github.sources, agentMcpServerMergeKey('github', github.server))
  return { config, server, remove }
}

it('keeps a Codex config save that lands just before Move replaces the file', async () => {
  const { config, server, remove } = await codexGithub()
  // Codex saves its config after Orca's last check of the bytes, before the new file goes in.
  race.at = config
  race.save = () => writeFileSync(config, `model = "user-just-saved"\n\n${server}`)
  await remove()

  expect(race.at).toBeNull()
  expect(readFileSync(config, 'utf8')).toBe('model = "user-just-saved"\n')
})

it('keeps the first Move backup when a Cursor save wins the second Move', async () => {
  const dir = join(home, '.cursor')
  const config = join(dir, 'mcp.json')
  const original =
    '{"mcpServers":{"docs":{"command":"docs","timeout":42},"db":{"command":"db"}}}\r\n'
  mkdirSync(dir)
  writeFileSync(config, original)
  const found = await discoverAgentMcpServers(
    { homeDir: home, env: {}, platform: 'darwin' },
    () => false
  )
  const move = (name: string) => {
    const row = found.find((entry) => entry.server.name === name)!
    return removeAgentMcpServerEntries(row.sources, agentMcpServerMergeKey(name, row.server))
  }
  expect(await move('docs')).toEqual([config])
  expect(readFileSync(`${config}.orca-move.bak`, 'utf8')).toBe(original)

  const saved = '{"mcpServers":{"db":{"command":"new-db"}}}'
  race.at = config
  race.save = () => writeFileSync(config, saved)
  await expect(move('db')).rejects.toThrow(AgentMcpConfigEditError)

  expect(readFileSync(config, 'utf8')).toBe(saved)
  expect(readFileSync(`${config}.orca-move.bak`, 'utf8')).toBe(original)
  expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
})

it.skipIf(process.platform === 'win32')(
  'keeps the config mode on the Move backup despite a restrictive umask',
  async () => {
    const config = join(home, 'mcp.json')
    writeFileSync(config, '{"mcpServers":{}}')
    chmodSync(config, 0o660)
    const previous = process.umask(0o077)
    try {
      await writeAgentConfigIfUnchanged(config, '{}', '{"mcpServers":{}}', { keepMoveBackup: true })
    } finally {
      process.umask(previous)
    }
    expect(lstatSync(`${config}.orca-move.bak`).mode & 0o777).toBe(0o660)
  }
)

it.skipIf(process.platform === 'win32')(
  'refuses a symlinked Move backup before editing the config',
  async () => {
    const config = join(home, 'mcp.json')
    const other = join(home, 'other')
    writeFileSync(config, '{"mcpServers":{}}')
    writeFileSync(other, 'untouched')
    symlinkSync(other, `${config}.orca-move.bak`)

    await expect(
      writeAgentConfigIfUnchanged(config, '{}', '{"mcpServers":{}}', { keepMoveBackup: true })
    ).rejects.toThrow('Refusing to overwrite symlinked backup')
    expect(readFileSync(config, 'utf8')).toBe('{"mcpServers":{}}')
    expect(readFileSync(other, 'utf8')).toBe('untouched')
    expect(lstatSync(`${config}.orca-move.bak`).isSymbolicLink()).toBe(true)
  }
)

it('leaves a config alone on a drive without hard links', async () => {
  const { config, server, remove } = await codexGithub()
  race.noLinks = true

  await expect(remove()).rejects.toThrow("can't edit")
  expect(readFileSync(config, 'utf8')).toBe(`model = "before"\n\n${server}`)
  expect(readdirSync(join(home, '.codex')).sort()).toEqual(['config.toml', 'config.toml.bak'])
})

it('puts back a config Orca held aside when it quit mid-publish', async () => {
  const config = join(home, 'mcp.json')
  writeFileSync(`${config}.orca-publishing`, '{ "mcpServers": { "mine": { "command": "m" } } }')

  expect(await readAgentConfigText(config)).toBe('{ "mcpServers": { "mine": { "command": "m" } } }')
  expect(readdirSync(home)).toEqual(['mcp.json'])
})

it('recovers a dead process per-publish hold without touching a live foreign hold', async () => {
  const config = join(home, 'mcp.json')
  // PID 1 (init/launchd) is always alive on POSIX; a huge PID is dead.
  const deadHold = `${config}.orca-publishing.2000000000.dead-uuid`
  writeFileSync(deadHold, '{"recovered":true}')
  expect(await readAgentConfigText(config)).toBe('{"recovered":true}')
  expect(readdirSync(home)).toEqual(['mcp.json'])

  if (process.platform !== 'win32') {
    const liveHold = `${config}.orca-publishing.1.live-uuid`
    writeFileSync(liveHold, '{"foreign":true}')
    expect(await readAgentConfigText(config)).toBe('{"recovered":true}')
    expect(readdirSync(home).sort()).toEqual(['mcp.json', 'mcp.json.orca-publishing.1.live-uuid'])
  }
})

it.skipIf(process.platform === 'win32')(
  'removes a dotfile symlink target without unlinking the symlink itself',
  async () => {
    mkdirSync(join(home, 'dotfiles'))
    const real = join(home, 'dotfiles', 'mcp.json')
    const linkPath = join(home, 'mcp.json')
    writeFileSync(real, '{}\n')
    symlinkSync(real, linkPath)

    expect(
      await removeAgentConfigIfUnchanged(linkPath, '{}\n', {
        held: `${linkPath}.orca-held-test`,
        emptyText: '{}\n'
      })
    ).toBe(true)
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true)
    expect(readdirSync(join(home, 'dotfiles'))).toEqual([])
  }
)

it.skipIf(process.platform === 'win32')(
  'edits the file a relative dotfile link names, read from its linked folder',
  async () => {
    // ~/.codex -> dotfiles/codex, and config.toml -> ../common/config.toml inside dotfiles.
    mkdirSync(join(home, 'dotfiles', 'codex'), { recursive: true })
    mkdirSync(join(home, 'dotfiles', 'common'))
    mkdirSync(join(home, 'common'))
    const real = join(home, 'dotfiles', 'common', 'config.toml')
    const decoy = join(home, 'common', 'config.toml')
    writeFileSync(real, 'a = 1\n')
    writeFileSync(decoy, 'a = 1\n')
    symlinkSync(join(home, 'dotfiles', 'codex'), join(home, '.codex'))
    symlinkSync('../common/config.toml', join(home, 'dotfiles', 'codex', 'config.toml'))

    const config = join(home, '.codex', 'config.toml')
    expect(await writeAgentConfigIfUnchanged(config, 'a = 2\n', 'a = 1\n')).toBe(true)
    expect([readFileSync(real, 'utf8'), readFileSync(decoy, 'utf8')]).toEqual([
      'a = 2\n',
      'a = 1\n'
    ])
    expect(lstatSync(join(home, 'dotfiles', 'codex', 'config.toml')).isSymbolicLink()).toBe(true)
  }
)
