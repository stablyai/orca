import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parse } from 'jsonc-parser'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listAgentMcpServers, moveAgentMcpServer } from '../agent-configs/agent-mcp-import'
import { listMcpServers, setMcpAgentFileAllowed, setMcpServerEnabled } from '../mcp-host-list'
import { addMcpServers } from '../mcp-host-list-add'
import { McpAgentFileLedger } from './mcp-agent-file-ledger'
import { syncMcpAgentFiles, type McpAgentFileSyncDeps } from './mcp-agent-file-sync'

/** Runs right after each read of a file: a save landing just after that read. */
const afterRead = vi.hoisted(() => {
  const state: { hook: ((path: string) => void) | null } = { hook: null }
  return state
})
const diskFull = vi.hoisted(() => ({ on: false }))
/** A drive with no hard links (FAT/exFAT, SMB, \\wsl$). */
const noHardLinks = vi.hoisted(() => ({ on: false }))
/** The agent creates the file just as Orca's exclusive create fails with a non-EEXIST error. */
const createFailsAfterPeer = vi.hoisted(() => {
  const state: { path: string | null } = { path: null }
  return state
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      const result = await fs.readFile(...args)
      afterRead.hook?.(String(args[0]))
      return result
    },
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      const [file, data, options] = args
      // A full disk lets part of the bytes land, then fails the write.
      if (diskFull.on && typeof data === 'string' && data.includes('"mcpServers"')) {
        await fs.writeFile(file, data.slice(0, 10), options)
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
      }
      return fs.writeFile(...args)
    },
    open: async (...args: Parameters<typeof fs.open>) => {
      if (createFailsAfterPeer.path !== null && String(args[0]) === createFailsAfterPeer.path) {
        await fs.writeFile(createFailsAfterPeer.path, '{"agent": true}')
        throw Object.assign(new Error('too many open files'), { code: 'EMFILE' })
      }
      return fs.open(...args)
    },
    link: async (...args: Parameters<typeof fs.link>) => {
      if (noHardLinks.on) {
        const code = process.platform === 'win32' ? 'EISDIR' : 'EPERM'
        throw Object.assign(new Error('operation not permitted'), { code })
      }
      return fs.link(...args)
    }
  }
})

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
const read = (path: string): string => readFileSync(path, 'utf8')

const CURSOR_BEFORE = `{
  // the user's own
  "mcpServers": {
    "context7": { "command": "npx", "args": ["-y", "@upstash/context7-mcp"] }
  },
  "theme": "dark"
}`
const GROK_BEFORE = 'model = "grok-4"\r\n\r\n[mcp_servers.github]\r\ncommand = "gh-mcp"'

afterEach(() => {
  diskFull.on = false
  noHardLinks.on = false
  createFailsAfterPeer.path = null
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function instance(folder: string, homeDir: string, userDataPath: string): McpAgentFileSyncDeps {
  return {
    folder,
    userDataPath,
    launcher: join(userDataPath, 'bin', 'orca'),
    context: { homeDir, env: {}, platform: 'darwin' },
    ledger: new McpAgentFileLedger(join(folder, '.orca', 'agent-files-ledger.json')),
    log: () => {}
  }
}

/** The keys of Orca's entries for `server` (named `<server>-<folder>-<hash>`). */
const serverKeys = (file: { mcpServers: Record<string, unknown> }, server: string): string[] =>
  Object.keys(file.mcpServers).filter((name) => name.startsWith(`${server}-orca-`))

async function setUp() {
  const homeDir = tempDir('mcp-agent-files-home-')
  const folder = tempDir('mcp-agent-files-list-')
  const paths = {
    grok: join(homeDir, '.grok', 'config.toml'),
    cursor: join(homeDir, '.cursor', 'mcp.json'),
    droid: join(homeDir, '.factory', 'mcp.json')
  }
  mkdirSync(join(homeDir, '.grok'))
  mkdirSync(join(homeDir, '.cursor'))
  writeFileSync(paths.grok, GROK_BEFORE)
  writeFileSync(paths.cursor, CURSOR_BEFORE)
  const add = (name: string) =>
    addMcpServers([{ name, command: 'npx', args: ['-y', name] }], { nameGiven: true }, folder)
  await add('postgres')
  await add('context7')
  return { homeDir, folder, paths }
}

describe("Orca's servers in agents' own MCP files", () => {
  it('keeps every original Cursor server in the backup across Move all and its bridge syncs', async () => {
    const { homeDir, folder, paths } = await setUp()
    const original =
      '{"mcpServers":{"docs":{"command":"docs-mcp","timeout":42},"wiki":{"command":"wiki-mcp","timeout":7}}}\r\n'
    writeFileSync(paths.cursor, original)
    await setMcpAgentFileAllowed('cursor', true, folder)
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    const host = {
      ...app,
      workspaceFor: async () => () => null,
      isOrcaProject: () => false,
      listReaches: async () => (agent: string) => agent === 'cursor'
    }
    for (const name of ['docs', 'wiki']) {
      const row = (await listAgentMcpServers(host)).find((entry) => entry.name === name)!
      await moveAgentMcpServer(host, row.key, (server) =>
        addMcpServers([server], { nameGiven: true }, folder)
      )
      await syncMcpAgentFiles(app)
    }

    expect(serverKeys(parse(read(paths.cursor)), 'wiki')).toHaveLength(1)
    expect(read(`${paths.cursor}.bak`)).toBe(original)
  })

  it('withdrawing consent leaves each file as it was plus only the user’s own edits', async () => {
    const { homeDir, folder, paths } = await setUp()
    const app = instance(folder, homeDir, join(homeDir, 'one', 'orca'))
    for (const agent of ['grok', 'cursor', 'droid'] as const) {
      await setMcpAgentFileAllowed(agent, true, folder)
    }
    await syncMcpAgentFiles(app)

    const cursor = parse(read(paths.cursor))
    const ours = serverKeys(cursor, 'postgres')
    expect(ours).toHaveLength(1)
    expect(cursor.mcpServers[ours[0]!].args.slice(0, 2)).toEqual(['mcp', 'connect'])
    // A server the user already keeps in the agent under its own name runs from there.
    expect(Object.keys(cursor.mcpServers).filter((name) => name.startsWith('context7'))).toEqual([
      'context7'
    ])
    const droid = JSON.parse(read(paths.droid))
    expect(droid.mcpServers[serverKeys(droid, 'postgres')[0]!].type).toBe('stdio')
    expect(read(paths.grok)).toMatch(/\[mcp_servers\.postgres-orca-[0-9a-f]+\]\r\n/)

    // Another profile, whose folder is also called `orca`, keeps its own same-named server beside.
    const other = instance(tempDir('mcp-agent-files-other-'), homeDir, join(homeDir, 'two', 'orca'))
    await addMcpServers(
      [{ name: 'postgres', command: 'npx', args: ['-y', 'postgres'] }],
      { nameGiven: true },
      other.folder
    )
    await setMcpAgentFileAllowed('cursor', true, other.folder)
    await syncMcpAgentFiles(other)
    expect(serverKeys(parse(read(paths.cursor)), 'postgres')).toHaveLength(2)

    // The user adds a setting of their own after Orca's entries.
    const edited = read(paths.cursor).replace(
      '"theme": "dark"',
      '"theme": "light",\n  "editor": "vim"'
    )
    writeFileSync(paths.cursor, edited)

    for (const agent of ['grok', 'cursor', 'droid'] as const) {
      await setMcpAgentFileAllowed(agent, false, folder)
    }
    await syncMcpAgentFiles(app)

    expect(read(paths.grok)).toBe(GROK_BEFORE)
    expect(existsSync(paths.droid)).toBe(false)
    const after = parse(read(paths.cursor))
    const left = serverKeys(after, 'postgres')
    expect(left).toHaveLength(1)
    expect(after.mcpServers[left[0]!].env.ORCA_USER_DATA_PATH).toBe(join(homeDir, 'two', 'orca'))
    expect(after.editor).toBe('vim')

    await setMcpAgentFileAllowed('cursor', false, other.folder)
    await syncMcpAgentFiles(other)
    expect(read(paths.cursor)).toBe(
      CURSOR_BEFORE.replace('"theme": "dark"', '"theme": "light",\n  "editor": "vim"')
    )
  })

  it('leaves no partial agent config when creating one fails partway', async () => {
    const { homeDir, folder, paths } = await setUp()
    await setMcpAgentFileAllowed('droid', true, folder)
    diskFull.on = true

    await syncMcpAgentFiles(instance(folder, homeDir, join(homeDir, 'orca')))

    expect(existsSync(paths.droid)).toBe(false)
    expect(readdirSync(dirname(paths.droid))).toEqual([])
  })

  it('keeps the tables Grok or the user saved between the block markers in config.toml', async () => {
    const { homeDir, folder, paths } = await setUp()
    writeFileSync(paths.grok, 'model = "grok-4"\n')
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    await setMcpAgentFileAllowed('grok', true, folder)
    await syncMcpAgentFiles(app)

    // toml_edit, which Grok saves with, prints a new table above the comments that end the file.
    const saved =
      '[mcp_servers.notes]\ncommand = "notes-mcp"\n\n# pinned\n[dashboard]\ngrouping = "state"\n'
    writeFileSync(
      paths.grok,
      read(paths.grok)
        .replace('[mcp_servers.context7-orca', '# mine\n[mcp_servers.context7-orca')
        .replace('# END ORCA', `\n${saved}# END ORCA`)
    )
    await syncMcpAgentFiles(app)

    const [users, ours] = read(paths.grok).split('\n# BEGIN ORCA MCP SERVERS ')
    expect(users).toBe(`model = "grok-4"\n\n# mine\n\n${saved}`)
    expect(ours!.match(/^\[.+-orca-/gm)).toEqual([
      '[mcp_servers.postgres-orca-',
      '[mcp_servers.context7-orca-'
    ])

    await setMcpAgentFileAllowed('grok', false, folder)
    await syncMcpAgentFiles(app)
    expect(read(paths.grok)).toBe(`model = "grok-4"\n\n# mine\n\n${saved}`)
  })

  // After the sync's own read, or after the read that decides the removal.
  it.each([1, 2])(
    'never deletes a save that lands after read %i of the last entry’s removal',
    async (at) => {
      const { homeDir, folder, paths } = await setUp()
      const app = instance(folder, homeDir, join(homeDir, 'orca'))
      await setMcpAgentFileAllowed('droid', true, folder)
      await syncMcpAgentFiles(app)
      await setMcpAgentFileAllowed('droid', false, folder)

      const save = '{ "mcpServers": { "mine": { "command": "my-mcp" } } }\n'
      let reads = 0
      afterRead.hook = (path) => {
        if (path.startsWith(paths.droid) && ++reads === at) {
          afterRead.hook = null
          writeFileSync(paths.droid, save)
        }
      }
      try {
        await syncMcpAgentFiles(app)
      } finally {
        afterRead.hook = null
      }
      expect(reads).toBeGreaterThanOrEqual(at)
      expect(read(paths.droid)).toBe(save)
      expect(readdirSync(dirname(paths.droid))).toEqual(['mcp.json'])
    }
  )
  it('rebuilds a file Orca wrote that a crash left blank from the user’s text, keeping the backup', async () => {
    const { homeDir, folder, paths } = await setUp()
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    for (const agent of ['grok', 'cursor'] as const) {
      await setMcpAgentFileAllowed(agent, true, folder)
    }
    await syncMcpAgentFiles(app)
    expect(read(`${paths.cursor}.bak`)).toBe(CURSOR_BEFORE)
    expect(read(`${paths.grok}.bak`)).toBe(GROK_BEFORE)

    writeFileSync(paths.cursor, '\0'.repeat(300))
    writeFileSync(paths.grok, '\0'.repeat(300))
    await syncMcpAgentFiles(app)
    const cursor = parse(read(paths.cursor))
    expect(serverKeys(cursor, 'postgres')).toHaveLength(1)
    expect(cursor.mcpServers.context7).toBeDefined()
    expect(read(paths.grok)).toContain('[mcp_servers.github]')
    expect(read(`${paths.cursor}.bak`)).toBe(CURSOR_BEFORE)
    expect(read(`${paths.grok}.bak`)).toBe(GROK_BEFORE)

    for (const agent of ['grok', 'cursor'] as const) {
      await setMcpAgentFileAllowed(agent, false, folder)
    }
    await syncMcpAgentFiles(app)
    expect(read(paths.cursor)).toBe(CURSOR_BEFORE)
    expect(read(paths.grok)).toBe(GROK_BEFORE)
  })

  it('removes Orca bridge entries when a server is disabled and restores them when re-enabled', async () => {
    const { homeDir, folder, paths } = await setUp()
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    await setMcpAgentFileAllowed('cursor', true, folder)
    await syncMcpAgentFiles(app)
    expect(serverKeys(parse(read(paths.cursor)), 'postgres')).toHaveLength(1)

    const postgres = (await listMcpServers(folder)).find((server) => server.name === 'postgres')!
    await setMcpServerEnabled(postgres.id, false, folder)
    await syncMcpAgentFiles(app)
    expect(read(paths.cursor)).toBe(CURSOR_BEFORE)

    await setMcpServerEnabled(postgres.id, true, folder)
    await syncMcpAgentFiles(app)
    expect(serverKeys(parse(read(paths.cursor)), 'postgres')).toHaveLength(1)
  })
})
