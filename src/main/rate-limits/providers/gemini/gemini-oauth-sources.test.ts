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

describe.skipIf(process.platform === 'win32')("writing back Gemini CLI's login", () => {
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
