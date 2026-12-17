import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({ full: false }))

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

function seedPiExtension(agentDir: string, file: string, managed = true): string {
  const target = join(agentDir, 'extensions', file)
  mkdirSync(join(agentDir, 'extensions'), { recursive: true })
  writeFileSync(
    target,
    managed ? '// @orca-managed-pi-extension\nexport default {}\n' : 'export default {}\n'
  )
  return target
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

  it('finds and removes managed Pi extensions in a relocated PI_CODING_AGENT_DIR', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'orca-pi-hook-files-'))
    dirs.push(homeDir)
    const customPiDir = join(homeDir, 'custom-pi-agent')
    const managedFile = seedPiExtension(customPiDir, 'orca-agent-status.ts', true)
    const userFile = seedPiExtension(customPiDir, 'orca-titlebar-spinner.ts', false)
    const env = { PI_CODING_AGENT_DIR: customPiDir }

    const found = await findPluginHookFiles({ homeDir, openCodeConfigDir: homeDir, env })
    expect(found).toEqual([{ agent: 'pi', paths: [managedFile] }])

    const removals = await removePluginHookFiles({ homeDir, openCodeConfigDir: homeDir, env })
    expect(removals).toEqual([{ agent: 'pi', paths: [managedFile], error: null }])
    expect(existsSync(managedFile)).toBe(false)
    expect(existsSync(userFile)).toBe(true)
  })

  it('finds and removes Prime Agent extensions in PRIME_AGENT_CODING_AGENT_DIR', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'orca-prime-hook-files-'))
    dirs.push(homeDir)
    const customPrimeDir = join(homeDir, 'custom-prime-agent')
    const managedFile = seedPiExtension(customPrimeDir, 'orca-agent-status.ts', true)
    const env = { PRIME_AGENT_CODING_AGENT_DIR: customPrimeDir }

    const found = await findPluginHookFiles({ homeDir, openCodeConfigDir: homeDir, env })
    expect(found).toEqual([{ agent: 'prime-agent', paths: [managedFile] }])

    const removals = await removePluginHookFiles({ homeDir, openCodeConfigDir: homeDir, env })
    expect(removals).toEqual([{ agent: 'prime-agent', paths: [managedFile], error: null }])
    expect(existsSync(managedFile)).toBe(false)
  })

  it('deduplicates PI_CODING_AGENT_DIR when it points to the default OMP agent dir', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'orca-omp-dedupe-hook-files-'))
    dirs.push(homeDir)
    const defaultOmpDir = join(homeDir, '.omp', 'agent')
    const managedFile = seedPiExtension(defaultOmpDir, 'orca-agent-status.ts', true)
    const env = { PI_CODING_AGENT_DIR: defaultOmpDir }

    const found = await findPluginHookFiles({ homeDir, openCodeConfigDir: homeDir, env })
    expect(found).toEqual([{ agent: 'omp', paths: [managedFile] }])

    const removals = await removePluginHookFiles({ homeDir, openCodeConfigDir: homeDir, env })
    expect(removals).toEqual([{ agent: 'omp', paths: [managedFile], error: null }])
    expect(existsSync(managedFile)).toBe(false)
  })

  it('ignores relative PI_CODING_AGENT_DIR values and keeps default home discovery', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'orca-pi-rel-hook-files-'))
    dirs.push(homeDir)
    const defaultPiFile = seedPiExtension(join(homeDir, '.pi', 'agent'), 'orca-agent-status.ts')
    const env = { PI_CODING_AGENT_DIR: 'relative/pi-agent' }

    const found = await findPluginHookFiles({ homeDir, openCodeConfigDir: homeDir, env })
    expect(found).toEqual([{ agent: 'pi', paths: [defaultPiFile] }])
  })
})
