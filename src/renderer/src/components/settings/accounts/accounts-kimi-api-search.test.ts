import { expect, it, vi } from 'vitest'
import { isKimiApiVisible } from './accounts-kimi-api-search'
import { getAccountsPaneSearchEntries } from './accounts-search'

it('keeps Kimi API search scoped to the local desktop across same-locale owner changes', () => {
  const local = { kind: 'local' } as const
  const remote = { kind: 'environment', environmentId: 'server' } as const
  const hasKimi = (target: typeof local | typeof remote, desktopHost = true) =>
    getAccountsPaneSearchEntries({ includeKimiApi: isKimiApiVisible(target, desktopHost) }).some(
      (entry) => entry.targetSectionId === 'accounts-kimi-api'
    )
  try {
    vi.stubGlobal('window', { api: { kimiApi: {} } })
    expect(hasKimi(local)).toBe(true)
    expect(hasKimi(remote)).toBe(false)
    expect(hasKimi(local, false)).toBe(false)
    expect(hasKimi(local)).toBe(true)
    vi.stubGlobal('window', { api: {} })
    expect(hasKimi(local)).toBe(false)
    vi.stubGlobal('window', { api: { kimiApi: {} }, __ORCA_WEB_CLIENT__: true })
    expect(hasKimi(local)).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})
