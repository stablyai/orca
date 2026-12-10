import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  getUserKeybindingsPath,
  readKeybindingFile,
  writeKeybindingOverride
} from './keybinding-file'

let homePath = ''

beforeEach(() => {
  homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-remote-'))
})

afterEach(() => {
  rmSync(homePath, { recursive: true, force: true })
})

it("saves and reads back a paired server's New Terminal chord, and refuses a malformed id", () => {
  const path = getUserKeybindingsPath(homePath)
  const actionId = 'remoteTerminal:f5e6c86c-9793-46dd-9b67-8650a83b5845'

  writeKeybindingOverride(path, 'darwin', 'tab.newAgent', [])
  writeKeybindingOverride(path, 'darwin', actionId, ['Mod+Alt+T'])

  const snapshot = readKeybindingFile(path, 'darwin')
  expect(snapshot.diagnostics).toEqual([])
  expect(snapshot.overrides[actionId]).toEqual(['Mod+Alt+T'])
  expect(JSON.parse(readFileSync(path, 'utf8')).platforms.darwin).toEqual({
    'tab.newAgent': [],
    [actionId]: ['Mod+Alt+T']
  })
  expect(() =>
    writeKeybindingOverride(path, 'darwin', 'remoteTerminal:../../etc', ['Mod+Alt+Y'])
  ).toThrow('Unknown keybinding action')
})
