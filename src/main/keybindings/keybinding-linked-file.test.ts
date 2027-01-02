import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { KeybindingService } from './keybinding-service'

it.skipIf(process.platform === 'win32')(
  'saves a shortcut through a linked keybindings file and keeps the link',
  () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    onTestFinished(() => rmSync(homePath, { recursive: true, force: true }))
    const linkedFile = join(homePath, 'dotfiles', 'keybindings.json')
    const configPath = join(homePath, '.orca', 'keybindings.json')
    mkdirSync(join(homePath, 'dotfiles'))
    mkdirSync(join(homePath, '.orca'))
    writeFileSync(linkedFile, '{"version":1,"keybindings":{},"platforms":{}}')
    symlinkSync(linkedFile, configPath)

    new KeybindingService({ homePath, platform: 'linux' }).setActionBindings('tab.newTerminal', [
      'Mod+Alt+A'
    ])

    expect(lstatSync(configPath).isSymbolicLink()).toBe(true)
    expect(JSON.parse(readFileSync(linkedFile, 'utf8')).platforms.linux).toEqual({
      'tab.newTerminal': ['Mod+Alt+A']
    })
  }
)
