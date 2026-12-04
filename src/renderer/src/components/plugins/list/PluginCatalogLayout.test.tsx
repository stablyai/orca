// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginCatalogLayout } from './PluginCatalogLayout'

afterEach(() => {
  cleanup()
})

describe('PluginCatalogLayout tabs', () => {
  it('renders the four filter tabs with accessible names matching their visible labels', () => {
    render(
      <PluginCatalogLayout
        filter="all"
        onFilterChange={vi.fn()}
        search=""
        onSearchChange={vi.fn()}
        installedCount={3}
        updateCount={2}
      >
        <div />
      </PluginCatalogLayout>
    )

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(4)
    expect(screen.getByRole('tab', { name: 'All' })).toBe(tabs[0])
    expect(screen.getByRole('tab', { name: 'Installed 3' })).toBe(tabs[1])
    expect(screen.getByRole('tab', { name: 'Browse' })).toBe(tabs[2])
    expect(screen.getByRole('tab', { name: 'Updates 2' })).toBe(tabs[3])
    expect(tabs[2].textContent).toBe('Browse')
  })

  it('omits the Updates tab when updateCount is 0', () => {
    render(
      <PluginCatalogLayout
        filter="all"
        onFilterChange={vi.fn()}
        search=""
        onSearchChange={vi.fn()}
        installedCount={0}
        updateCount={0}
      >
        <div />
      </PluginCatalogLayout>
    )

    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['All', 'Installed0', 'Browse'])
    expect(screen.getByRole('tab', { name: 'Browse' })).toBe(tabs[2])
    expect(screen.queryByRole('tab', { name: /Updates/ })).toBeNull()
  })
})
