// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuiboNotificationBell } from './QuiboNotificationBell'
import { QuiboTopBar } from './QuiboTopBar'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

vi.mock('@/lib/keyboard/shortcut-platform', () => ({
  getShortcutPlatform: () => 'darwin' as const
}))

afterEach(cleanup)

function renderTopBar(): void {
  render(
    <QuiboTopBar
      onOpenSearch={() => undefined}
      sidebarCollapsed={false}
      onToggleSidebar={() => undefined}
      bell={
        <QuiboNotificationBell
          attention={{ items: [], unread: [], older: [], loading: false }}
          activeOrgName={null}
          showComputer={false}
          active={false}
          onOpenItem={() => undefined}
          onSeeAll={() => undefined}
        />
      }
    />
  )
}

describe('QuiboTopBar window drag region', () => {
  it('keeps drag on the bar and an explicit middle handle, with no-drag around controls', () => {
    renderTopBar()

    const bar = document.querySelector('[data-quibo-topbar]')
    expect(bar).toBeTruthy()
    expect(bar!.querySelector('[data-quibo-topbar-drag]')).toBeTruthy()
    expect(bar!.className).not.toMatch(/webkit-app-region/)

    const bell = screen.getByTestId('quibo-bell')
    expect(bell.closest('.titlebar-no-drag')).toBeTruthy()

    const search = screen.getByTestId('quibo-topbar-search')
    expect(search.closest('.titlebar-no-drag')).toBeTruthy()

    const sidebarToggle = screen.getByRole('button', { name: 'Hide sidebar' })
    expect(sidebarToggle.closest('.titlebar-no-drag')).toBeTruthy()
  })

  it('declares -webkit-app-region: drag for [data-quibo-topbar] in main.css', () => {
    const cssPath = join(import.meta.dirname, '../../assets/main.css')
    const css = readFileSync(cssPath, 'utf8')
    expect(css).toMatch(/\[data-quibo-topbar\]\s*\{[^}]*-webkit-app-region:\s*drag/)
    expect(css).toMatch(/\.titlebar-no-drag\s*\{[^}]*-webkit-app-region:\s*no-drag/)
  })
})
