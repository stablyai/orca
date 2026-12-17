import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { registerOpenCodeTuiPlugin } from './opencode-tui-config-registration'

const dirs: string[] = []
const BOM = String.fromCharCode(0xfeff)

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function setup(): { configPath: string; dir: string; entry: string; href: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-opencode-tui-config-')))
  dirs.push(dir)
  const entry = join(dir, 'plugins', 'orca-opencode-status-tui', 'tui.js')
  return { configPath: join(dir, 'tui.jsonc'), dir, entry, href: pathToFileURL(entry).href }
}

describe('registerOpenCodeTuiPlugin', () => {
  it('appends the entry and keeps comments inside the plugin list', () => {
    const { configPath, dir, entry, href } = setup()
    writeFileSync(
      configPath,
      `{
  "theme": "tokyonight",
  "plugin": [
    // pinned: 0.4 breaks the sidebar
    "opencode-sidebar@0.3.2",
    // "opencode-vim-mode"
  ]
}
`
    )

    registerOpenCodeTuiPlugin(dir, entry, 'canonical')

    expect(readFileSync(configPath, 'utf8')).toBe(`{
  "theme": "tokyonight",
  "plugin": [
    // pinned: 0.4 breaks the sidebar
    "opencode-sidebar@0.3.2",
    "${href}",
    // "opencode-vim-mode"
  ]
}
`)
  })

  it('leaves the file byte-identical when the entry is already listed', () => {
    const { configPath, dir, entry, href } = setup()
    const text = `{
  "plugin": [
    // pinned: 0.4 breaks the sidebar
    "opencode-sidebar@0.3.2",
    "${href}",
    // "opencode-vim-mode"
  ]
}
`
    writeFileSync(configPath, text)

    registerOpenCodeTuiPlugin(dir, entry, 'canonical')

    expect(readFileSync(configPath, 'utf8')).toBe(text)
  })

  it('registers into a tui.jsonc an editor saved with a UTF-8 BOM and keeps the BOM', () => {
    const { configPath, dir, entry, href } = setup()
    writeFileSync(
      configPath,
      `${BOM}{\n  "plugin": [\n    // pinned: 0.4 breaks the sidebar\n    "opencode-sidebar@0.3.2"\n  ]\n}\n`
    )

    registerOpenCodeTuiPlugin(dir, entry, 'canonical')

    const written = `${BOM}{\n  "plugin": [\n    // pinned: 0.4 breaks the sidebar\n    "opencode-sidebar@0.3.2",\n    "${href}"\n  ]\n}\n`
    expect(readFileSync(configPath, 'utf8')).toBe(written)

    registerOpenCodeTuiPlugin(dir, entry, 'canonical')
    expect(readFileSync(configPath, 'utf8')).toBe(written)
  })

  it('rebases relative overlay entries in place and keeps comments', () => {
    const { configPath, dir, entry, href } = setup()
    writeFileSync(
      configPath,
      '{\n  "plugin": [\n    ["../shared.js", { "on": true }],\n    // local\n    "./local.js",\n  ]\n}\n'
    )

    registerOpenCodeTuiPlugin(dir, entry, 'overlay')

    const local = pathToFileURL(join(dir, 'local.js')).href
    const shared = pathToFileURL(join(dir, '..', 'shared.js')).href
    expect(readFileSync(configPath, 'utf8')).toBe(
      `{\n  "plugin": [\n    ["${shared}", { "on": true }],\n    // local\n    "${local}",\n    "${href}",\n  ]\n}\n`
    )
  })

  it('registers into the active last plugin array when duplicate plugin keys exist and stays idempotent', () => {
    const { configPath, dir, entry, href } = setup()
    writeFileSync(configPath, '{"plugin":"not-an-array","plugin":["file:///existing"]}')
    registerOpenCodeTuiPlugin(dir, entry, 'canonical')
    const afterFirst = readFileSync(configPath, 'utf8')
    expect(afterFirst).toBe(`{"plugin":"not-an-array","plugin":["file:///existing","${href}"]}`)
    registerOpenCodeTuiPlugin(dir, entry, 'canonical')
    expect(readFileSync(configPath, 'utf8')).toBe(afterFirst)

    writeFileSync(configPath, '{"plugin":["file:///old"],"plugin":["file:///active"]}')
    registerOpenCodeTuiPlugin(dir, entry, 'canonical')
    const afterSecond = readFileSync(configPath, 'utf8')
    expect(afterSecond).toBe(`{"plugin":["file:///old"],"plugin":["file:///active","${href}"]}`)
    registerOpenCodeTuiPlugin(dir, entry, 'canonical')
    expect(readFileSync(configPath, 'utf8')).toBe(afterSecond)
  })
})
