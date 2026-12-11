import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { getUserKeybindingsPath, readKeybindingFile } from './keybinding-file'

let homePath = ''

beforeEach(() => {
  homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-bom-'))
})

afterEach(() => {
  rmSync(homePath, { recursive: true, force: true })
})

it('reads a keybindings file saved with a UTF-8 BOM', () => {
  const path = getUserKeybindingsPath(homePath)
  mkdirSync(dirname(path), { recursive: true })
  const document = { version: 1, keybindings: { 'tab.newTerminal': ['Mod+Alt+A'] } }
  writeFileSync(path, `\uFEFF${JSON.stringify(document)}`)

  const snapshot = readKeybindingFile(path, 'darwin')

  expect(snapshot.diagnostics).toEqual([])
  expect(snapshot.overrides['tab.newTerminal']).toEqual(['Mod+Alt+A'])
})
