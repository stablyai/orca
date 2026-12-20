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
import { agentMcpConfigLocations } from '../agent-configs/agent-mcp-config-locations'
import { agentMcpConfigServersIn } from '../agent-configs/agent-mcp-config-read'
import { listAgentMcpServers, moveAgentMcpServer } from '../agent-configs/agent-mcp-import'
import { agentOwnMcpServerNames } from '../agent-own-mcp-server-names'
import { setMcpAgentFileAllowed } from '../mcp-host-list'
import { addMcpServers } from '../mcp-host-list-add'
import { mcpAgentFileHeldPath, mcpAgentFileMarkers } from './mcp-agent-file-entry'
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

  it('writes Kimi Code’s bridge entries to $KIMI_CODE_HOME/mcp.json and takes them back out', async () => {
    const { homeDir, folder } = await setUp()
    // Nothing under the default ~/.kimi-code: the override alone decides where Orca writes.
    const kimiHome = tempDir('mcp-agent-files-kimi-')
    const path = join(kimiHome, 'mcp.json')
    const before =
      '{\n  "mcpServers": {\n    "context7": { "url": "https://mcp.context7.com/mcp" }\n  }\n}\n'
    writeFileSync(path, before)
    await setMcpAgentFileAllowed('kimi', true, folder)
    const app: McpAgentFileSyncDeps = {
      ...instance(folder, homeDir, join(homeDir, 'orca')),
      context: { homeDir, env: { KIMI_CODE_HOME: kimiHome }, platform: 'darwin' }
    }
    await syncMcpAgentFiles(app)

    const after = parse(read(path))
    const ours = serverKeys(after, 'postgres')
    expect(ours).toHaveLength(1)
    const entry = after.mcpServers[ours[0]!]
    expect(entry.command).toBe(app.launcher)
    expect(entry.args.slice(0, 2)).toEqual(['mcp', 'connect'])
    expect(entry.args.slice(3)).toEqual(['--agent', 'kimi'])
    expect(entry.env.ORCA_USER_DATA_PATH).toBe(join(homeDir, 'orca'))
    // Kimi Code infers stdio from `command`; a `type` field would be Droid's spelling, not its own.
    expect(entry.type).toBeUndefined()
    // The user's own same-named server keeps the bare name and Orca adds no bridge for it.
    expect(Object.keys(after.mcpServers).filter((name) => name.startsWith('context7'))).toEqual([
      'context7'
    ])
    expect(existsSync(join(homeDir, '.kimi-code', 'mcp.json'))).toBe(false)

    await setMcpAgentFileAllowed('kimi', false, folder)
    await syncMcpAgentFiles(app)
    expect(read(path)).toBe(before)
  })

  it('recovers the latest user text while a retired Grok block awaits repair', async () => {
    const { homeDir, folder, paths } = await setUp()
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    await setMcpAgentFileAllowed('grok', true, folder)
    await syncMcpAgentFiles(app)
    const managed = read(paths.grok)
    const { endMarker } = mcpAgentFileMarkers(app.userDataPath)
    const example = `[example]\r\ntext = """\r\n${endMarker}\r\n"""`
    writeFileSync(paths.grok, managed.replace(endMarker, example))
    await addMcpServers(
      [{ name: 'extra', command: 'npx', args: ['extra'] }],
      { nameGiven: true },
      folder
    )
    await syncMcpAgentFiles(app)
    const revised = example.replace('[example]', '[revised]')
    writeFileSync(paths.grok, read(paths.grok).replace(example, revised))

    const moved = {
      ...app,
      context: { ...app.context, env: { GROK_HOME: join(homeDir, 'other') } }
    }
    await setMcpAgentFileAllowed('grok', false, folder)
    await syncMcpAgentFiles(moved)
    const remaining = managed.replace(endMarker, revised)
    expect(read(paths.grok)).toBe(remaining)

    writeFileSync(paths.grok, '\0'.repeat(300))
    await syncMcpAgentFiles(moved)
    expect(read(paths.grok)).toBe(remaining)

    writeFileSync(paths.grok, managed + revised)
    await syncMcpAgentFiles(moved)
    expect(read(paths.grok)).toBe(`${GROK_BEFORE}\r\n${revised}`)
  })

  it('leaves no partial agent config when creating one fails partway', async () => {
    const { homeDir, folder, paths } = await setUp()
    await setMcpAgentFileAllowed('droid', true, folder)
    diskFull.on = true

    await syncMcpAgentFiles(instance(folder, homeDir, join(homeDir, 'orca')))

    expect(existsSync(paths.droid)).toBe(false)
    expect(readdirSync(dirname(paths.droid))).toEqual([])
  })

  it('creates a missing agent config on a drive without hard links', async () => {
    const { homeDir, folder, paths } = await setUp()
    await setMcpAgentFileAllowed('droid', true, folder)
    noHardLinks.on = true

    await syncMcpAgentFiles(instance(folder, homeDir, join(homeDir, 'orca')))

    const droid = JSON.parse(read(paths.droid))
    expect(serverKeys(droid, 'postgres')).toHaveLength(1)
    expect(readdirSync(dirname(paths.droid))).toEqual(['mcp.json'])
  })

  it('keeps a config the agent created when the exclusive create fails without a link', async () => {
    const { homeDir, folder, paths } = await setUp()
    await setMcpAgentFileAllowed('droid', true, folder)
    noHardLinks.on = true
    createFailsAfterPeer.path = paths.droid

    await syncMcpAgentFiles(instance(folder, homeDir, join(homeDir, 'orca')))

    expect(read(paths.droid)).toBe('{"agent": true}')
  })

  // agy leaves an empty file behind, which must read as no servers rather than as unparseable.
  // Terminal agy ignores GEMINI_HOME; only an Orca-owned `--gemini-dir` chat home relocates the file.
  it('fills Antigravity’s empty MCP file and removes it again on withdrawal', async () => {
    const { homeDir, folder } = await setUp()
    const path = join(homeDir, '.gemini', 'config', 'mcp_config.json')
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '')
    expect(
      agentMcpConfigServersIn({ agent: 'antigravity', path, format: 'json', scope: 'user' }, '')
    ).toEqual([])
    const chatHome = join(homeDir, 'antigravity-agy-chat')
    const chatFile = '{ "mcpServers": { "mine": { "command": "my-mcp" } } }\n'
    mkdirSync(join(chatHome, 'config'), { recursive: true })
    writeFileSync(join(chatHome, 'config', 'mcp_config.json'), chatFile)
    const app = {
      ...instance(folder, homeDir, join(homeDir, 'orca')),
      context: { homeDir, env: { GEMINI_HOME: chatHome }, platform: 'darwin' as const }
    }
    await setMcpAgentFileAllowed('antigravity', true, folder)
    await syncMcpAgentFiles(app)

    expect(read(join(chatHome, 'config', 'mcp_config.json'))).toBe(chatFile)
    expect(
      await agentOwnMcpServerNames('antigravity', { GEMINI_HOME: chatHome }, join(homeDir, 'repo'))
    ).toEqual(['mine'])
    expect(
      await agentMcpConfigLocations('antigravity', {
        homeDir,
        env: { GEMINI_HOME: join(homeDir, 'custom-gemini') },
        platform: 'darwin',
        forLaunch: true
      })
    ).toEqual([{ agent: 'antigravity', path, format: 'json', scope: 'user' }])
    const agy = JSON.parse(read(path))
    const [name] = serverKeys(agy, 'postgres')
    expect(agy.mcpServers[name!]).toEqual({
      command: join(homeDir, 'orca', 'bin', 'orca'),
      args: ['mcp', 'connect', expect.any(String), '--agent', 'antigravity'],
      env: { ORCA_USER_DATA_PATH: join(homeDir, 'orca') }
    })

    await setMcpAgentFileAllowed('antigravity', false, folder)
    await syncMcpAgentFiles(app)
    expect(existsSync(path)).toBe(false)
  })

  it('renames entries an earlier Orca wrote under the plain server name on the next sync', async () => {
    const { homeDir, folder, paths } = await setUp()
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    await setMcpAgentFileAllowed('cursor', true, folder)
    await syncMcpAgentFiles(app)
    // What the earlier naming left: the same entry, and the ledger's record of it, as `postgres`.
    const [name] = serverKeys(parse(read(paths.cursor)), 'postgres')
    const ledgerPath = join(folder, '.orca', 'agent-files-ledger.json')
    writeFileSync(paths.cursor, read(paths.cursor).replace(`"${name}"`, '"postgres"'))
    writeFileSync(ledgerPath, read(ledgerPath).replaceAll(`\\"${name}\\"`, '\\"postgres\\"'))
    writeFileSync(ledgerPath, read(ledgerPath).replace(`"${name}"`, '"postgres"'))
    // ...and the user has edited the file since, so only the ledger's copy of the entry tells it apart.
    writeFileSync(paths.cursor, read(paths.cursor).replace('"dark"', '"light"'))

    await syncMcpAgentFiles(app)
    const renamed = parse(read(paths.cursor))
    expect(Object.keys(renamed.mcpServers)).toEqual(['context7', name])

    await setMcpAgentFileAllowed('cursor', false, folder)
    await syncMcpAgentFiles(app)
    expect(read(paths.cursor)).toBe(CURSOR_BEFORE.replace('"dark"', '"light"'))
  })

  it.each([
    [
      '{',
      '{\n  // keep: my token lives in ~/.factory/env',
      '{\n  // keep: my token lives in ~/.factory/env\n}\n'
    ],
    [
      '"mcpServers": {',
      '"mcpServers": {\n    // keep: my token lives in ~/.factory/env',
      '{\n  "mcpServers": {\n    // keep: my token lives in ~/.factory/env\n  }\n}\n'
    ]
  ])('keeps a file Orca made once the user writes a comment after %s', async (at, noted, left) => {
    const { homeDir, folder, paths } = await setUp()
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    await setMcpAgentFileAllowed('droid', true, folder)
    await syncMcpAgentFiles(app)
    writeFileSync(paths.droid, read(paths.droid).replace(at, noted))

    await setMcpAgentFileAllowed('droid', false, folder)
    await syncMcpAgentFiles(app)
    expect(read(paths.droid)).toBe(left)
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

  it('puts back a file that a removal stopped by a quit left held', async () => {
    const { homeDir, folder, paths } = await setUp()
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    await setMcpAgentFileAllowed('droid', true, folder)
    await syncMcpAgentFiles(app)
    await setMcpAgentFileAllowed('droid', false, folder)
    // The user's save, moved to the held name just before Orca quit.
    const save = '{ "mcpServers": { "mine": { "command": "my-mcp" } } }\n'
    writeFileSync(mcpAgentFileHeldPath(paths.droid, app.userDataPath), save)
    rmSync(paths.droid)

    await syncMcpAgentFiles(app)
    expect(read(paths.droid)).toBe(save)
    expect(readdirSync(dirname(paths.droid))).toEqual(['mcp.json'])
  })
  it('cleans up orphaned JSON entries identifiable as this Orca even without a ledger record', async () => {
    const { homeDir, folder, paths } = await setUp()
    const app = instance(folder, homeDir, join(homeDir, 'one', 'orca'))
    await setMcpAgentFileAllowed('cursor', true, folder)
    await syncMcpAgentFiles(app)
    expect(serverKeys(parse(read(paths.cursor)), 'postgres')).toHaveLength(1)

    // Simulate a crash between file publish and ledger write, then withdrawing consent.
    rmSync(join(folder, '.orca', 'agent-files-ledger.json'), { force: true })
    await setMcpAgentFileAllowed('cursor', false, folder)
    await syncMcpAgentFiles(app)

    expect(serverKeys(parse(read(paths.cursor)), 'postgres')).toEqual([])
    expect(parse(read(paths.cursor)).mcpServers.context7).toBeDefined()
  })
  it('fills a file a crash left blank but leaves a truncated one as it is', async () => {
    const { homeDir, folder, paths } = await setUp()
    writeFileSync(paths.grok, '\0\0\0\0')
    writeFileSync(paths.cursor, '\0\0\0\0')
    mkdirSync(join(homeDir, '.factory'))
    writeFileSync(paths.droid, ' \r\n')
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    for (const agent of ['grok', 'cursor', 'droid'] as const) {
      await setMcpAgentFileAllowed(agent, true, folder)
    }
    await syncMcpAgentFiles(app)
    expect(read(paths.grok)).toMatch(/\[mcp_servers\.postgres-orca-[0-9a-f]+\]/)
    expect(serverKeys(parse(read(paths.cursor)), 'postgres')).toHaveLength(1)
    expect(serverKeys(JSON.parse(read(paths.droid)), 'postgres')).toHaveLength(1)

    for (const agent of ['grok', 'cursor', 'droid'] as const) {
      await setMcpAgentFileAllowed(agent, false, folder)
    }
    await syncMcpAgentFiles(app)
    expect(read(paths.grok)).toBe('')
    expect(existsSync(paths.cursor)).toBe(false)
    expect(existsSync(paths.droid)).toBe(false)

    const truncated = '{\n  "mcpServers": {\n    "mine": { "command": "my-'
    writeFileSync(paths.cursor, truncated)
    await setMcpAgentFileAllowed('cursor', true, folder)
    await syncMcpAgentFiles(app)
    expect(read(paths.cursor)).toBe(truncated)
  })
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
  it('recovers a NUL-filled file from the rolling backup when the ledger record is gone', async () => {
    const { homeDir, folder, paths } = await setUp()
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    await setMcpAgentFileAllowed('cursor', true, folder)
    await syncMcpAgentFiles(app)
    expect(read(`${paths.cursor}.bak`)).toBe(CURSOR_BEFORE)

    // A crash NUL-fills the file and takes the ledger with it.
    writeFileSync(paths.cursor, '\0'.repeat(300))
    rmSync(join(folder, '.orca', 'agent-files-ledger.json'), { force: true })
    await syncMcpAgentFiles(app)
    const cursor = parse(read(paths.cursor))
    expect(serverKeys(cursor, 'postgres')).toHaveLength(1)
    expect(cursor.mcpServers.context7).toBeDefined()
    expect(read(`${paths.cursor}.bak`)).toBe(CURSOR_BEFORE)

    // The next material write replaces the backup only with text still holding the user's own.
    await addMcpServers(
      [{ name: 'redis', command: 'npx', args: ['-y', 'redis'] }],
      { nameGiven: true },
      folder
    )
    await syncMcpAgentFiles(app)
    const next = parse(read(paths.cursor))
    expect(serverKeys(next, 'redis')).toHaveLength(1)
    expect(next.mcpServers.context7).toBeDefined()
    expect(parse(read(`${paths.cursor}.bak`)).mcpServers.context7).toBeDefined()
  })
  it('treats an emptied JSON file Orca wrote as none, so servers the user removed stay removed', async () => {
    const { homeDir, folder, paths } = await setUp()
    const app = instance(folder, homeDir, join(homeDir, 'orca'))
    await setMcpAgentFileAllowed('cursor', true, folder)
    await syncMcpAgentFiles(app)
    expect(parse(read(paths.cursor)).mcpServers.context7).toBeDefined()

    writeFileSync(paths.cursor, '')
    await syncMcpAgentFiles(app)
    await syncMcpAgentFiles(app)
    const cursor = parse(read(paths.cursor))
    expect(serverKeys(cursor, 'postgres')).toHaveLength(1)
    expect(cursor.mcpServers.context7).toBeUndefined()
    expect(cursor.theme).toBeUndefined()
    expect(read(`${paths.cursor}.bak`)).toBe(CURSOR_BEFORE)

    await setMcpAgentFileAllowed('cursor', false, folder)
    await syncMcpAgentFiles(app)
    expect(existsSync(paths.cursor)).toBe(false)
  })
})
