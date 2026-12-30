import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => vi.unstubAllEnvs())

// A release may take these programs over ready-made, and nothing in them says how they were built.
it('never lets a server or a core program run chat app plugins that Orca has not checked', async () => {
  vi.stubEnv('ORCA_CHAT_APP_PLUGINS', 'main')
  const { ORCAD_PRODUCTION_DEFINES } = await import('./orcad-entry-build.mjs')
  const { desktopCoreBuildArgs } = await import('../../desktop-build/desktop-core-aot-entries.mjs')
  expect(ORCAD_PRODUCTION_DEFINES.ORCA_CHAT_APP_PLUGINS).toBe('"approved"')
  expect(desktopCoreBuildArgs([], process.cwd()).defineArgs).toContain(
    'ORCA_CHAT_APP_PLUGINS="approved"'
  )
})
