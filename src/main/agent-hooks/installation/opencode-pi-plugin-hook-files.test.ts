import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as DurableFileWriteModule from '../../filesystem/durable-file-write'

const diskFull = vi.hoisted(() => ({ on: false }))

// A full disk lets part of the bytes land, then fails the write.
vi.mock('../../filesystem/durable-file-write', async (importOriginal) => {
  const actual = await importOriginal<typeof DurableFileWriteModule>()
  const writeTempFileDurable: typeof actual.writeTempFileDurable = async (path, payload, mode) => {
    if (diskFull.on && typeof payload === 'string') {
      writeFileSync(path, payload.slice(0, 10), { mode })
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    await actual.writeTempFileDurable(path, payload, mode)
  }
  return { ...actual, writeTempFileDurable }
})

import { removePluginHookFiles } from './opencode-pi-plugin-hook-files'

const dirs: string[] = []
const BOM = String.fromCharCode(0xfeff)

afterEach(() => {
  diskFull.on = false
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function expectTuiEntryRemoved(bom: string, list: string, expected: string): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-hook-files-'))
  dirs.push(dir)
  const entry = join(dir, 'plugins', 'orca-opencode-status-tui', 'tui.js')
  mkdirSync(join(dir, 'plugins', 'orca-opencode-status-tui'), { recursive: true })
  writeFileSync(entry, 'process.env.ORCA_AGENT_HOOK_PORT\n')
  const configPath = join(dir, 'tui.jsonc')
  const wrap = (body: string): string =>
    `{\n  "plugin": ${body.replaceAll('"H"', `"${pathToFileURL(entry).href}"`)}\n}\n`
  writeFileSync(configPath, bom + wrap(list))

  await removePluginHookFiles({ homeDir: dir, openCodeConfigDir: dir, agents: ['opencode'] })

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

  it('keeps the user tui.json whole when the rewrite fails partway', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-hook-files-'))
    dirs.push(dir)
    const entry = join(dir, 'plugins', 'orca-opencode-status-tui', 'tui.js')
    mkdirSync(join(dir, 'plugins', 'orca-opencode-status-tui'), { recursive: true })
    writeFileSync(entry, 'process.env.ORCA_AGENT_HOOK_PORT\n')
    const configPath = join(dir, 'tui.jsonc')
    const original = `{\n  "plugin": ["x", "${pathToFileURL(entry).href}"]\n}\n`
    writeFileSync(configPath, original)
    diskFull.on = true

    const [removal] = await removePluginHookFiles({
      homeDir: dir,
      openCodeConfigDir: dir,
      agents: ['opencode']
    })

    expect(removal.error).toContain('no space left on device')
    expect(readFileSync(configPath, 'utf8')).toBe(original)
    expect(readdirSync(dir).sort()).toEqual(['plugins', 'tui.jsonc'])
    expect(readdirSync(join(dir, 'plugins', 'orca-opencode-status-tui'))).toEqual(['tui.js'])
  })
})
