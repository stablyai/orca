import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const login = (account: string) =>
  JSON.stringify({
    access_token: `${account}-access`,
    refresh_token: `${account}-refresh`,
    expiry_date: 1,
    id_token: `${account}-id`
  })

// Why: these readers resolve the Gemini and OpenCode paths from the POSIX HOME layout.
const skipOnWindows = process.platform === 'win32'

describe.skipIf(skipOnWindows)("writing back Gemini CLI's login", () => {
  let home = ''
  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.resetModules()
    await rm(home, { recursive: true, force: true })
  })

  it('keeps a login Gemini CLI saved after Orca read the file, and its other fields otherwise', async () => {
    home = await mkdtemp(join(tmpdir(), 'gemini-oauth-'))
    vi.stubEnv('HOME', home)
    const path = join(home, '.gemini', 'oauth_creds.json')
    await mkdir(join(home, '.gemini'))
    await writeFile(path, login('a'))
    const { readGeminiCredentials, saveGeminiCredentials } = await import('./gemini-oauth-sources')

    const stale = await readGeminiCredentials()
    await writeFile(path, login('b'))
    const refreshed = { ...stale!.credentials, access_token: 'a-new' }
    expect(await saveGeminiCredentials(refreshed, stale!.raw)).toBeNull()
    expect(await readFile(path, 'utf8')).toBe(login('b'))

    const current = await readGeminiCredentials()
    await saveGeminiCredentials({ ...current!.credentials, access_token: 'b-new' }, current!.raw)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      access_token: 'b-new',
      refresh_token: 'b-refresh',
      expiry_date: 1,
      id_token: 'b-id'
    })
  })
})

describe.skipIf(skipOnWindows)('reading credentials saved with a UTF-8 BOM', () => {
  let home = ''
  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.resetModules()
    await rm(home, { recursive: true, force: true })
  })

  it('reads Gemini CLI login saved with a BOM without changing the text it was read from', async () => {
    home = await mkdtemp(join(tmpdir(), 'gemini-oauth-'))
    vi.stubEnv('HOME', home)
    await mkdir(join(home, '.gemini'))
    const raw = `\uFEFF${login('a')}`
    await writeFile(join(home, '.gemini', 'oauth_creds.json'), raw)
    const { readGeminiCredentials } = await import('./gemini-oauth-sources')

    const snapshot = await readGeminiCredentials()

    expect(snapshot?.credentials.access_token).toBe('a-access')
    expect(snapshot?.raw).toBe(raw)
  })

  it('reads an OpenCode auth.json saved with a BOM', async () => {
    home = await mkdtemp(join(tmpdir(), 'gemini-oauth-'))
    const dataHome = join(home, 'xdg')
    vi.stubEnv('HOME', home)
    vi.stubEnv('XDG_DATA_HOME', dataHome)
    await mkdir(join(dataHome, 'opencode'), { recursive: true })
    await writeFile(
      join(dataHome, 'opencode', 'auth.json'),
      `\uFEFF${JSON.stringify({
        google: { type: 'oauth', access: 'saved-access', expires: 1, refresh: 'saved-refresh' }
      })}`
    )
    const { readAuthJson } = await import('./gemini-oauth-sources')

    expect(await readAuthJson()).toEqual({
      google: { type: 'oauth', access: 'saved-access', expires: 1, refresh: 'saved-refresh' }
    })
  })
})
