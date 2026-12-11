import { describe, expect, it } from 'vitest'
import {
  buildLinuxAutostartDesktopEntry,
  parseLinuxAutostartDesktopEntry,
  resolveLinuxAutostartDesktopFilePath,
  resolveLinuxAutostartExecPath
} from './linux-autostart-desktop-entry'

describe('Linux autostart desktop-entry paths and codec', () => {
  it('preserves an absolute config directory whose final character is a space', () => {
    expect(
      resolveLinuxAutostartDesktopFilePath({ XDG_CONFIG_HOME: '/tmp/alice/config ' }, '/home/alice')
    ).toBe('/tmp/alice/config /autostart/orca-ide.desktop')
  })

  it('preserves an AppImage filename whose final character is a space', () => {
    expect(
      resolveLinuxAutostartExecPath(
        { APPIMAGE: '/home/alice/Applications/Orca.AppImage ' },
        '/tmp/.mount_Orca/orca-ide'
      )
    ).toBe('/home/alice/Applications/Orca.AppImage ')
  })

  it('encodes both desktop-string and Exec quoting layers', () => {
    const entry = buildLinuxAutostartDesktopEntry('/tmp/apps\\\\/Orca.AppImage', false)
    expect(entry.split('\n').find((line) => line.startsWith('Exec='))).toBe(
      `Exec="/tmp/apps${'\\'.repeat(8)}/Orca.AppImage"`
    )
  })

  it('keeps a minimized flag inside the executable path separate from an argument', () => {
    expect(
      parseLinuxAutostartDesktopEntry(
        '[Desktop Entry]\nType=Application\nExec="/tmp/--orca-start-minimized/Orca.AppImage"\n'
      )
    ).toEqual({ openAtLogin: true, startMinimized: false })
  })
})
