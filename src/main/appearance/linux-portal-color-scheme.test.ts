import { describe, expect, it } from 'vitest'
import {
  parsePortalColorSchemeReply,
  parsePortalColorSchemeSignal
} from './linux-portal-color-scheme'

describe('XDG portal color-scheme parsing', () => {
  it('decodes ReadOne and the nested deprecated Read replies from gdbus call', () => {
    expect(parsePortalColorSchemeReply('(<uint32 1>,)\n')).toBe('dark')
    expect(parsePortalColorSchemeReply('(<<uint32 2>>,)\n')).toBe('light')
    // GNOME's light mode reports "no preference".
    expect(parsePortalColorSchemeReply('(<uint32 0>,)\n')).toBe('light')
    expect(parsePortalColorSchemeReply('(<uint32 3>,)\n')).toBeNull()
    expect(parsePortalColorSchemeReply("(<'dark'>,)\n")).toBeUndefined()
  })

  it('reads only appearance color-scheme SettingChanged lines from gdbus monitor', () => {
    const line = (namespace: string, key: string, value: string) =>
      `/org/freedesktop/portal/desktop: org.freedesktop.portal.Settings.SettingChanged ('${namespace}', '${key}', ${value})`

    expect(
      parsePortalColorSchemeSignal(line('org.freedesktop.appearance', 'color-scheme', '<uint32 1>'))
    ).toBe('dark')
    expect(
      parsePortalColorSchemeSignal(line('org.freedesktop.appearance', 'color-scheme', '<uint32 2>'))
    ).toBe('light')
    expect(
      parsePortalColorSchemeSignal(line('org.freedesktop.appearance', 'accent-color', '<uint32 1>'))
    ).toBeUndefined()
    expect(
      parsePortalColorSchemeSignal(
        line('org.gnome.desktop.interface', 'color-scheme', "<'prefer-dark'>")
      )
    ).toBeUndefined()
    expect(
      parsePortalColorSchemeSignal(
        'Monitoring signals on object /org/freedesktop/portal/desktop owned by org.freedesktop.portal.Desktop'
      )
    ).toBeUndefined()
  })
})
