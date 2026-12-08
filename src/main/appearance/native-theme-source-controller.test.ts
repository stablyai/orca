import { describe, expect, it } from 'vitest'
import type { PortalColorScheme } from './linux-portal-color-scheme'
import { createNativeThemeSourceController } from './native-theme-source-controller'

type ThemeSource = 'system' | 'light' | 'dark'

function fakePortal() {
  const portal = {
    report: (_scheme: PortalColorScheme) => {},
    watching: false
  }
  const watch = (onChange: (scheme: PortalColorScheme) => void) => {
    portal.watching = true
    portal.report = onChange
    return () => {
      portal.watching = false
    }
  }
  return { portal, watch }
}

describe('createNativeThemeSourceController', () => {
  it('resolves "system" from the desktop color scheme as it changes', () => {
    const nativeTheme: { themeSource: ThemeSource } = { themeSource: 'system' }
    const { portal, watch } = fakePortal()
    const setThemeSource = createNativeThemeSourceController(nativeTheme, watch)

    setThemeSource('system')
    portal.report('dark')
    expect(nativeTheme.themeSource).toBe('dark')
    portal.report('light')
    expect(nativeTheme.themeSource).toBe('light')
    portal.report(null)
    expect(nativeTheme.themeSource).toBe('system')
  })

  it('keeps an explicit theme and stops watching until "system" is chosen again', () => {
    const nativeTheme: { themeSource: ThemeSource } = { themeSource: 'system' }
    const { portal, watch } = fakePortal()
    const setThemeSource = createNativeThemeSourceController(nativeTheme, watch)

    setThemeSource('system')
    portal.report('dark')
    setThemeSource('light')
    expect(nativeTheme.themeSource).toBe('light')
    expect(portal.watching).toBe(false)

    setThemeSource('system')
    expect(nativeTheme.themeSource).toBe('system')
    portal.report('dark')
    expect(nativeTheme.themeSource).toBe('dark')
  })

  it('leaves "system" to Electron when the portal cannot be watched', () => {
    const nativeTheme: { themeSource: ThemeSource } = { themeSource: 'dark' }
    const setThemeSource = createNativeThemeSourceController(nativeTheme, () => {
      throw new Error('no gdbus')
    })

    setThemeSource('system')
    expect(nativeTheme.themeSource).toBe('system')
  })
})
