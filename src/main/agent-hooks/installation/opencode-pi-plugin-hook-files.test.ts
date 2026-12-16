import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted((): { full: boolean; onSync?: () => void } => ({ full: false }))

// A full disk: the file is opened (an in-place write truncates it), a few bytes land, the rest fails.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const failAfter = async (landed: Promise<void>): Promise<never> => {
    await landed
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  }
  const writeFile: typeof actual.writeFile = (path, data, options) =>
    disk.full
      ? failAfter(actual.writeFile(path, String(data).slice(0, 10), options))
      : actual.writeFile(path, data, options)
  const open: typeof actual.open = async (...args) => {
    const handle = await actual.open(...args)
    if (disk.onSync) {
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        disk.onSync?.()
        await sync()
      }
    }
    if (disk.full) {
      const write = handle.writeFile.bind(handle)
      handle.writeFile = (data: unknown) => failAfter(write(String(data).slice(0, 10)))
    }
    return handle
  }
  return { ...actual, writeFile, open }
})

import { findPluginHookFiles, removePluginHookFiles } from './opencode-pi-plugin-hook-files'

const dirs: string[] = []
const BOM = String.fromCharCode(0xfeff)

afterEach(() => {
  disk.full = false
  disk.onSync = undefined
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function seedTuiPlugin(): { dir: string; entry: string; href: string } {
  const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-hook-files-'))
  dirs.push(dir)
  const entry = join(dir, 'plugins', 'orca-opencode-status-tui', 'tui.js')
  mkdirSync(join(dir, 'plugins', 'orca-opencode-status-tui'), { recursive: true })
  writeFileSync(entry, 'process.env.ORCA_AGENT_HOOK_PORT\n')
  return { dir, entry, href: pathToFileURL(entry).href }
}

const removeOpenCodePlugin = (dir: string) =>
  removePluginHookFiles({ homeDir: dir, openCodeConfigDir: dir, agents: ['opencode'] })

async function expectTuiEntryRemoved(bom: string, list: string, expected: string): Promise<void> {
  const { dir, href } = seedTuiPlugin()
  const configPath = join(dir, 'tui.jsonc')
  const wrap = (body: string): string =>
    `{\n  "plugin": ${body.replaceAll('"H"', `"${href}"`)}\n}\n`
  writeFileSync(configPath, bom + wrap(list))

  await removeOpenCodePlugin(dir)

  expect(readFileSync(configPath, 'utf8')).toBe(bom + wrap(expected))
}

describe('removePluginHookFiles', () => {
  it.each([
    [
      'keeps the comments around it',
      '[\n    // pinned\n    "a",\n    "H",\n    // "b"\n  ]',
      '[\n    // pinned\n    "a",\n    // "b"\n  ]'
    ],
    [
      'keeps comments around the only entry',
      '[\n    // a\n    "H"\n    // b\n  ]',
      '[\n    // a\n    // b\n  ]'
    ],
    [
      'keeps a comment before the last entry',
      '[\n    "x",\n    // a\n    "H"\n  ]',
      '[\n    "x"\n    // a\n  ]'
    ],
    [
      'keeps a same-line comment',
      '[\n    "x",\n    "H", // a\n    "y"\n  ]',
      '[\n    "x",\n    // a\n    "y"\n  ]'
    ],
    [
      'keeps a comment before its comma',
      '[\n    "x",\n    "H" /* a */,\n    "y"\n  ]',
      '[\n    "x",\n    /* a */\n    "y"\n  ]'
    ],
    ['removes every copy', '[\n    "H",\n    "x",\n    "H",\n  ]', '[\n    "x",\n  ]'],
    ['edits a one-line list', '["x", "H", "y"]', '["x", "y"]'],
    ['edits the end of a one-line list', '["x", "H"]', '["x"]']
  ])('drops the OpenCode TUI entry from tui.jsonc and %s', async (_name, list, expected) => {
    await expectTuiEntryRemoved('', list, expected)
  })

  it('drops a dangling TUI entry from a tui.jsonc an editor saved with a UTF-8 BOM', async () => {
    await expectTuiEntryRemoved(BOM, '[\n    "x",\n    "H"\n  ]', '[\n    "x"\n  ]')
  })

  it('keeps tui.jsonc whole and tui.js for a retry when the rewrite hits a full disk', async () => {
    const { dir, entry, href } = seedTuiPlugin()
    const configPath = join(dir, 'tui.jsonc')
    const original = `{\n  // mine\n  "plugin": ["x", "${href}"]\n}\n`
    writeFileSync(configPath, original)
    disk.full = true

    const [removal] = await removeOpenCodePlugin(dir)

    expect(removal.error).toBe('ENOSPC: no space left on device, write')
    expect(readFileSync(configPath, 'utf8')).toBe(original)
    expect(readdirSync(dir).sort()).toEqual(['plugins', 'tui.jsonc'])
    expect(readFileSync(entry, 'utf8')).toBe('process.env.ORCA_AGENT_HOOK_PORT\n')
  })

  it.skipIf(process.platform === 'win32')(
    'updates a dotfile-managed tui.jsonc through its symlink and keeps its mode',
    async () => {
      const { dir, href } = seedTuiPlugin()
      const realPath = join(dir, 'dotfiles-tui.jsonc')
      writeFileSync(realPath, `{\n  "plugin": ["x", "${href}"]\n}\n`)
      chmodSync(realPath, 0o660)
      const configPath = join(dir, 'tui.jsonc')
      symlinkSync(realPath, configPath)

      await removeOpenCodePlugin(dir)

      expect(lstatSync(configPath).isSymbolicLink()).toBe(true)
      expect(readFileSync(realPath, 'utf8')).toBe('{\n  "plugin": ["x"]\n}\n')
      expect(statSync(realPath).mode & 0o777).toBe(0o660)
    }
  )
})

it.skipIf(process.platform === 'win32')(
  'refuses an unapproved OpenCode config after a symlink changes',
  async () => {
    const { dir, entry, href } = seedTuiPlugin()
    const config = join(dir, 'tui.json')
    const before = join(dir, 'before')
    const after = join(dir, 'after')
    const content = JSON.stringify({ plugin: [href] })
    writeFileSync(before, content)
    writeFileSync(after, content)
    symlinkSync(before, config)
    const locations = { homeDir: dir, openCodeConfigDir: dir }
    const [preview] = await findPluginHookFiles(locations)
    expect(preview.paths).toContain(realpathSync(before))
    rmSync(config)
    symlinkSync(after, config)
    const [result] = await removePluginHookFiles({
      ...locations,
      assertApprovedPaths: (_, paths) => {
        if (paths.some((path) => !preview.paths.includes(path))) {
          throw new Error('unconfirmed')
        }
      }
    })
    expect(result.error).toBe('unconfirmed')
    expect(readFileSync(after, 'utf8')).toBe(content)
    expect(readFileSync(entry, 'utf8')).toContain('ORCA_AGENT_HOOK_PORT')
  }
)

it('revalidates the Pi extensions directory after approval and before unlink', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pi-hook-files-'))
  dirs.push(dir)
  const link = join(dir, '.pi', 'agent', 'extensions')
  mkdirSync(join(dir, '.pi', 'agent'), { recursive: true })
  const before = join(dir, 'before')
  const after = join(dir, 'after')
  const marker = '// @orca-managed-pi-extension'
  for (const target of [before, after]) {
    mkdirSync(target)
    writeFileSync(join(target, 'orca-prefill.ts'), marker)
  }
  symlinkSync(before, link, 'junction')
  const [preview] = await findPluginHookFiles({ homeDir: dir, openCodeConfigDir: dir })
  const [result] = await removePluginHookFiles({
    homeDir: dir,
    agents: ['pi'],
    assertApprovedPaths: (_, paths) => {
      if (paths.some((path) => !preview.paths.includes(path))) {
        throw new Error('unconfirmed')
      }
      rmSync(link, { recursive: true })
      symlinkSync(after, link, 'junction')
    }
  })
  expect(result.error).toBe('unconfirmed')
  expect(readFileSync(join(before, 'orca-prefill.ts'), 'utf8')).toBe(marker)
  expect(readFileSync(join(after, 'orca-prefill.ts'), 'utf8')).toBe(marker)
})

it.each(['in-place edit', 'new inode'])(
  'keeps a plugin changed during TUI config sync (%s)',
  async (change) => {
    const { dir, entry, href } = seedTuiPlugin()
    const config = join(dir, 'tui.json')
    writeFileSync(config, JSON.stringify({ plugin: [href] }))
    const replacement =
      change === 'in-place edit' ? 'user code' : 'process.env.ORCA_AGENT_HOOK_PORT // replacement'
    disk.onSync = () => {
      disk.onSync = undefined
      if (change === 'new inode') {
        renameSync(entry, join(dir, 'previous.js'))
      }
      writeFileSync(entry, replacement)
    }
    await removeOpenCodePlugin(dir)
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({ plugin: [] })
    expect(readFileSync(entry, 'utf8')).toBe(replacement)
  }
)
