import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  getUserKeybindingsPath,
  readKeybindingFile,
  writeKeybindingOverride
} from './keybinding-file'

let path = ''
let homePath = ''

beforeEach(() => {
  homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-open-in-'))
  path = getUserKeybindingsPath(homePath)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({ version: 1, keybindings: {} }))
})

afterEach(() => {
  rmSync(homePath, { recursive: true, force: true })
})

// Open in rows exist only in settings, so a dropped id would silently lose the user's shortcut on restart.
it('keeps an Open in application shortcut across a write and read', () => {
  writeKeybindingOverride(path, 'darwin', 'openIn:zed', ['Mod+Alt+Z'])

  const snapshot = readKeybindingFile(path, 'darwin')

  expect(snapshot.diagnostics).toEqual([])
  expect(snapshot.overrides['openIn:zed']).toEqual(['Mod+Alt+Z'])
})
