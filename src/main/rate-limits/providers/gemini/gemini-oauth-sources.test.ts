import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BYTE_ORDER_MARK } from '../../../../shared/text/byte-order-mark'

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

  it('reads BOM-prefixed oauth_creds.json and opencode auth.json and preserves raw for saveGeminiCredentials', async () => {
    home = await mkdtemp(join(tmpdir(), 'gemini-oauth-bom-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('XDG_DATA_HOME', join(home, 'xdg'))
    vi.stubEnv('APPDATA', '')
    await mkdir(join(home, '.gemini'), { recursive: true })
    await mkdir(join(home, 'xdg', 'opencode'), { recursive: true })
    const credsPath = join(home, '.gemini', 'oauth_creds.json')
    await writeFile(credsPath, `${BYTE_ORDER_MARK}${login('bom')}`)
    const opencodeAuth = { google: { type: 'oauth', access: 'tok', expires: 123, refresh: 'ref' } }
    await writeFile(
      join(home, 'xdg', 'opencode', 'auth.json'),
      `${BYTE_ORDER_MARK}${JSON.stringify(opencodeAuth)}`
    )
    const { readAuthJson, readGeminiCredentials, saveGeminiCredentials } =
      await import('./gemini-oauth-sources')

    expect(await readAuthJson()).toEqual(opencodeAuth)
    const snapshot = await readGeminiCredentials()
    expect(snapshot?.credentials.access_token).toBe('bom-access')
    const saved = await saveGeminiCredentials(
      { ...snapshot!.credentials, access_token: 'bom-refreshed' },
      snapshot!.raw
    )
    expect(saved?.credentials.access_token).toBe('bom-refreshed')
  })
})
