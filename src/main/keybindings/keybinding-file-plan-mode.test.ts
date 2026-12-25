import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readKeybindingFile, writeKeybindingOverride } from './keybinding-file'

it('preserves a saved macOS Paste reservation while adding a working Plan chord', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-plan-mode-'))
  try {
    const path = join(directory, 'keybindings.json')
    const action = 'chat.toggleCodexPlanMode'
    writeFileSync(path, JSON.stringify({ version: 1, keybindings: { [action]: ['Mod+V'] } }))
    expect(readKeybindingFile(path, 'darwin').overrides[action]).toEqual(['Mod+V'])
    expect(
      writeKeybindingOverride(path, 'darwin', action, ['Mod+V', 'Shift+Tab']).overrides[action]
    ).toEqual(['Mod+V', 'Shift+Tab'])
    expect(readKeybindingFile(path, 'darwin').overrides[action]).toEqual(['Mod+V', 'Shift+Tab'])
    expect(() => writeKeybindingOverride(path, 'darwin', action, ['Cmd+V', 'Shift+Tab'])).toThrow()
    expect(() => writeKeybindingOverride(path, 'darwin', action, ['Mod+V', 'Mod+D'])).toThrow()
    expect(() => writeKeybindingOverride(path, 'darwin', action, ['DoubleTap+Alt'])).toThrow()
    expect(readKeybindingFile(path, 'darwin').overrides[action]).toEqual(['Mod+V', 'Shift+Tab'])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
