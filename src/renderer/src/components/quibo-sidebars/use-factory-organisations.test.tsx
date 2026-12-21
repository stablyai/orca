// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFactoryOrganisations } from './use-factory-organisations'

function stubOrganisations(reply: () => Promise<unknown>): void {
  vi.stubGlobal('api', {
    plugins: { invokeCommand: vi.fn(reply) }
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useFactoryOrganisations', () => {
  it('offers the real organisations and the active one when the plugin lists them', async () => {
    stubOrganisations(async () => ({
      names: ['Northwind Studio', 'Acme Robotics'],
      active: 'Acme Robotics',
      sample: false
    }))

    const { result } = renderHook(() => useFactoryOrganisations(true))

    await waitFor(() => expect(result.current).toBeDefined())
    expect(result.current?.names).toEqual(['Northwind Studio', 'Acme Robotics'])
    expect(result.current?.active).toBe('Acme Robotics')
  })

  it('falls back to the default organisation name when the plugin has none active', async () => {
    stubOrganisations(async () => ({ names: [], active: '', sample: false }))

    const { result } = renderHook(() => useFactoryOrganisations(true))

    await waitFor(() => expect(result.current).toBeDefined())
    expect(result.current?.names).toEqual([])
    expect(result.current?.active).toBe('Default org')
  })

  it('offers no switcher when the plugin is absent', async () => {
    stubOrganisations(async () => {
      throw new Error('plugin disabled')
    })

    const { result } = renderHook(() => useFactoryOrganisations(true))

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(result.current).toBeUndefined()
  })
})
