import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { resolveExternalEditorLaunchSpec } from './external-editor-launch'
import { isWindowsGuiExecutable, showWindowsGuiExecutableWindow } from './windows-gui-executable'

const root = mkdtempSync(join(tmpdir(), 'orca-gui-exe-'))
afterAll(() => removeTreeSync(root))

function writePeImage(name: string, subsystem: number): string {
  const image = Buffer.alloc(0x200)
  image.write('MZ', 0, 'latin1')
  image.writeUInt32LE(0x80, 0x3c)
  image.write('PE\0\0', 0x80, 'latin1')
  image.writeUInt16LE(subsystem, 0x80 + 24 + 68)
  const path = join(root, name)
  writeFileSync(path, image)
  return path
}

describe('isWindowsGuiExecutable', () => {
  it('reads the PE optional-header subsystem', async () => {
    expect(await isWindowsGuiExecutable(writePeImage('gui.exe', 2))).toBe(true)
    expect(await isWindowsGuiExecutable(writePeImage('console.exe', 3))).toBe(false)
  })

  it('rejects non-PE, truncated, missing and non-.exe files', async () => {
    const text = join(root, 'text.exe')
    writeFileSync(text, 'MZ not really')
    expect(await isWindowsGuiExecutable(text)).toBe(false)
    expect(await isWindowsGuiExecutable(join(root, 'missing.exe'))).toBe(false)
    expect(await isWindowsGuiExecutable(writePeImage('gui.com', 2))).toBe(false)
  })

  it.runIf(process.platform === 'win32')('classifies real system images', async () => {
    const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
    expect(await isWindowsGuiExecutable(join(system32, 'charmap.exe'))).toBe(true)
    expect(await isWindowsGuiExecutable(join(system32, 'cmd.exe'))).toBe(false)
  })
})

describe('Open in launch for a Windows GUI executable', () => {
  const target = 'C:\\work\\a.txt'
  const launch = (command: string) =>
    showWindowsGuiExecutableWindow(
      resolveExternalEditorLaunchSpec(command, target, { platform: 'win32' }),
      'win32'
    )

  it('does not hide the first window of a GUI app', async () => {
    expect(await launch(writePeImage('editor.exe', 2))).toMatchObject({
      kind: 'executable',
      hideWindowsConsole: false
    })
  })

  it('leaves an unresolved bare name alone when the current folder has a GUI exe of that name', async () => {
    writePeImage('orca-unresolved-editor.exe', 2)
    const previousFolder = process.cwd()
    process.chdir(root)
    try {
      expect(await isWindowsGuiExecutable('orca-unresolved-editor.exe')).toBe(true)
      expect(await launch('orca-unresolved-editor.exe')).toMatchObject({
        spawnCmd: 'orca-unresolved-editor.exe',
        hideWindowsConsole: true
      })
    } finally {
      process.chdir(previousFolder)
    }
  })

  it('still hides console executables and leaves other platforms alone', async () => {
    expect(await launch(writePeImage('tool.exe', 3))).toMatchObject({ hideWindowsConsole: true })
    const gui = resolveExternalEditorLaunchSpec(writePeImage('other.exe', 2), target, {
      platform: 'win32'
    })
    expect(await showWindowsGuiExecutableWindow(gui, 'linux')).toBe(gui)
  })
})
