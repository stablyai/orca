// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuiboComputerOption } from './quibo-shell-types'
import { QuiboTopBar } from './QuiboTopBar'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

vi.mock('@/lib/keyboard/shortcut-platform', () => ({
  getShortcutPlatform: () => 'darwin' as const
}))

afterEach(cleanup)

const localComputer: QuiboComputerOption = {
  id: 'local',
  label: 'Mac mini',
  subtitle: 'This Mac',
  target: { kind: 'local' },
  online: true,
  connection: 'connected',
  transport: 'local',
  isLocal: true,
  address: null
}

function renderTopBar(): void {
  render(
    <QuiboTopBar
      computers={[localComputer]}
      activeComputer={localComputer}
      onSelectComputer={() => undefined}
      onOpenSettings={() => undefined}
      onOpenSearch={() => undefined}
      sidebarCollapsed={false}
      onToggleSidebar={() => undefined}
      health={{
        hostname: 'Mac mini',
        address: '100.110.82.11',
        cpuPercent: 12,
        memoryUsedGb: 4,
        memoryTotalGb: 16,
        memoryFreeGb: 12,
        memoryFreePercent: 75,
        workerSlotsActive: 0,
        workerSlotsMax: 5,
        engineOnline: true,
        notionConnected: true
      }}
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

    const switcher = screen.getByTestId('quibo-computer-switcher')
    expect(switcher.closest('.titlebar-no-drag')).toBeTruthy()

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
