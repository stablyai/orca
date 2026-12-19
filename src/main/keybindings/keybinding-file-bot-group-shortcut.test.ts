import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { getEffectiveKeybindingsForAction } from '../../shared/keybindings/effective'
import { KeybindingService } from './keybinding-service'
import { getUserKeybindingsPath } from './keybinding-file'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

function createHome(): string {
  const homePath = mkdtempSync(join(tmpdir(), 'orca-bot-group-keybindings-'))
  homes.push(homePath)
  return homePath
}

function writeUserFile(homePath: string, document: unknown): void {
  const path = getUserKeybindingsPath(homePath)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(document))
}

describe('botGroup.newThread keybinding file loading', () => {
  it('keeps a saved Cmd+Option+N override and yields the new room default', () => {
    for (const actionId of ['tab.newTerminal', 'sidebar.left.toggle', 'chat.find'] as const) {
      const homePath = createHome()
      writeUserFile(homePath, {
        version: 1,
        keybindings: { [actionId]: ['Mod+Alt+N'] }
      })
      const snapshot = new KeybindingService({ homePath, platform: 'darwin' }).getSnapshot()

      expect(snapshot.diagnostics).toEqual([])
      expect(snapshot.overrides[actionId]).toEqual(['Mod+Alt+N'])
      expect(snapshot.overrides['botGroup.newThread']).toBeUndefined()
      expect(
        getEffectiveKeybindingsForAction('botGroup.newThread', 'darwin', snapshot.overrides)
      ).toEqual([])
      expect(getEffectiveKeybindingsForAction(actionId, 'darwin', snapshot.overrides)).toEqual([
        'Mod+Alt+N'
      ])
    }
  })

  it('keeps the macOS room default when no earlier override owns the chord', () => {
    const snapshot = new KeybindingService({
      homePath: createHome(),
      platform: 'darwin'
    }).getSnapshot()
    expect(snapshot.diagnostics).toEqual([])
    expect(
      getEffectiveKeybindingsForAction('botGroup.newThread', 'darwin', snapshot.overrides)
    ).toEqual(['Mod+Alt+N'])
  })

  it('rejects Settings writes that collide with Find in chat', () => {
    const fresh = new KeybindingService({ homePath: createHome(), platform: 'darwin' })
    fresh.setActionBindings('chat.find', ['Mod+Alt+Shift+8'])
    expect(() => fresh.setActionBindings('botGroup.newThread', ['Mod+Alt+Shift+8'])).toThrow(
      /conflicts with another shortcut \(Find in chat\)/
    )

    const homePath = createHome()
    writeUserFile(homePath, {
      version: 1,
      keybindings: { 'chat.find': ['Mod+Alt+N'] }
    })
    const service = new KeybindingService({ homePath, platform: 'darwin' })
    expect(service.getSnapshot().overrides['chat.find']).toEqual(['Mod+Alt+N'])
    expect(() => service.setActionBindings('botGroup.newThread', ['Mod+Alt+N'])).toThrow(
      /Find in chat/
    )
  })
})
