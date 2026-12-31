import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllEnvs())

// A release may take these programs over ready-made, and nothing in them says how they were built.
it('never builds chat apps into a server or a core program', async () => {
  vi.stubEnv('ORCA_CHAT_APP_PLUGINS', 'main')
  const { ORCAD_PRODUCTION_DEFINES } = await import('./orcad-entry-build.mjs')
  const { desktopCoreBuildArgs } = await import('../../desktop-build/desktop-core-aot-entries.mjs')
  expect(ORCAD_PRODUCTION_DEFINES.ORCA_CHAT_APP_PLUGINS).toBe('"off"')
  expect(desktopCoreBuildArgs([], process.cwd()).defineArgs).toContain(
    'ORCA_CHAT_APP_PLUGINS="off"'
  )
})
