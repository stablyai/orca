import { afterEach, describe, expect, it, vi } from 'vitest'

const webClientGlobal = globalThis as { __ORCA_WEB_CLIENT__?: boolean }

async function statusBarEntryTitles(): Promise<string[]> {
  // Why: the entries are cached per locale, so each window kind needs a fresh module.
  vi.resetModules()
  const { getStatusBarEntries } = await import('./appearance-search')
  return getStatusBarEntries().map((entry) => entry.title)
}

describe('status bar settings search', () => {
  afterEach(() => {
    delete webClientGlobal.__ORCA_WEB_CLIENT__
  })

  it('finds Keep awake on desktop but not in the paired web client, which has no switch for it', async () => {
    expect(await statusBarEntryTitles()).toContain('Keep awake')

    webClientGlobal.__ORCA_WEB_CLIENT__ = true
    expect(await statusBarEntryTitles()).not.toContain('Keep awake')
  })
})
