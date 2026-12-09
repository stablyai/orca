import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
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
})
