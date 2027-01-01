import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { getEffectiveKeybindingsForAction } from '../../shared/keybindings/effective'
import { getUserKeybindingsPath, readKeybindingFile } from './keybinding-file'

let homePath = ''

beforeEach(() => {
  homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-bot-nav-'))
})

afterEach(() => {
  rmSync(homePath, { recursive: true, force: true })
})

it('keeps a saved Mod+Shift+K override instead of stripping it for Previous bot', () => {
  const path = getUserKeybindingsPath(homePath)
  mkdirSync(dirname(path), { recursive: true })
  const document = { version: 1, keybindings: { 'sidebar.search.toggle': ['Mod+Shift+K'] } }
  writeFileSync(path, JSON.stringify(document))

  const snapshot = readKeybindingFile(path, 'darwin')

  expect(snapshot.diagnostics).toEqual([])
  expect(snapshot.overrides['sidebar.search.toggle']).toEqual(['Mod+Shift+K'])
  expect(
    getEffectiveKeybindingsForAction('sidebar.search.toggle', 'darwin', snapshot.overrides)
  ).toEqual(['Mod+Shift+K'])
  // Previous bot yields the chord it only holds by default.
  expect(getEffectiveKeybindingsForAction('bot.navigateUp', 'darwin', snapshot.overrides)).toEqual(
    []
  )
})
