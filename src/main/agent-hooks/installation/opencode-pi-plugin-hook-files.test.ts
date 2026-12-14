import {
  chmodSync,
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
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as retryOps from '../../../shared/file-write/windows-retry-file-operations'
import { removePluginHookFiles } from './opencode-pi-plugin-hook-files'

const dirs: string[] = []
const BOM = String.fromCharCode(0xfeff)

afterEach(() => {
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

  it('keeps the original TUI config and no temp file when replacing it fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-hook-files-'))
    dirs.push(dir)
    const entry = join(dir, 'plugins', 'orca-opencode-status-tui', 'tui.js')
    mkdirSync(join(dir, 'plugins', 'orca-opencode-status-tui'), { recursive: true })
    writeFileSync(entry, 'process.env.ORCA_AGENT_HOOK_PORT\n')
    const configPath = join(dir, 'tui.jsonc')
    const original = `{\n  "plugin": ["x", "${pathToFileURL(entry).href}"]\n}\n`
    writeFileSync(configPath, original)

    const publish = vi
      .spyOn(retryOps, 'renameFileWithWindowsRetryAsync')
      .mockRejectedValue(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }))
    try {
      await removePluginHookFiles({ homeDir: dir, openCodeConfigDir: dir, agents: ['opencode'] })
    } finally {
      publish.mockRestore()
    }

    expect(readFileSync(configPath, 'utf8')).toBe(original)
    expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([])
  })

  it('updates a dotfile-managed TUI config through its symlink and keeps its mode', async () => {
    if (process.platform === 'win32') {
      return
    }
    const dir = mkdtempSync(join(tmpdir(), 'orca-opencode-hook-files-'))
    dirs.push(dir)
    const entry = join(dir, 'plugins', 'orca-opencode-status-tui', 'tui.js')
    mkdirSync(join(dir, 'plugins', 'orca-opencode-status-tui'), { recursive: true })
    writeFileSync(entry, 'process.env.ORCA_AGENT_HOOK_PORT\n')
    const realPath = join(dir, 'dotfiles-tui.jsonc')
    writeFileSync(realPath, `{\n  "plugin": ["x", "${pathToFileURL(entry).href}"]\n}\n`)
    chmodSync(realPath, 0o640)
    const configPath = join(dir, 'tui.jsonc')
    symlinkSync(realPath, configPath)

    await removePluginHookFiles({ homeDir: dir, openCodeConfigDir: dir, agents: ['opencode'] })

    expect(lstatSync(configPath).isSymbolicLink()).toBe(true)
    expect(readFileSync(realPath, 'utf8')).toBe('{\n  "plugin": ["x"]\n}\n')
    expect(statSync(realPath).mode & 0o777).toBe(0o640)
  })
})
