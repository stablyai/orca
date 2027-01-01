import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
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

describe('extracting Gemini CLI OAuth client credentials', () => {
  let root = ''
  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.resetModules()
    await rm(root, { recursive: true, force: true })
  })

  it('finds gemini on PATH without running where.exe or which', async () => {
    root = await mkdtemp(join(tmpdir(), 'gemini-cli-path-'))
    const binDir = join(root, 'bin')
    const oauthDir = join(
      root,
      'lib',
      'node_modules',
      '@google',
      'gemini-cli',
      'node_modules',
      '@google',
      'gemini-cli-core',
      'dist',
      'src',
      'code_assist'
    )
    await mkdir(binDir, { recursive: true })
    await mkdir(oauthDir, { recursive: true })
    await writeFile(
      join(oauthDir, 'oauth2.js'),
      "export const OAUTH_CLIENT_ID = 'test-client-id'\nexport const OAUTH_CLIENT_SECRET = 'test-client-secret'\n"
    )
    const isWin = process.platform === 'win32'
    const geminiBin = join(binDir, isWin ? 'gemini.cmd' : 'gemini')
    await writeFile(geminiBin, isWin ? '@echo off\r\n' : '#!/bin/sh\n')
    if (!isWin) {
      await chmod(geminiBin, 0o755)
    }
    const sentinel = join(root, 'lookup-ran')
    if (isWin) {
      const sys32 = join(root, 'SystemRoot', 'System32')
      await mkdir(sys32, { recursive: true })
      await writeFile(join(sys32, 'where.exe'), 'not-a-valid-binary')
      vi.stubEnv('SystemRoot', join(root, 'SystemRoot'))
      vi.stubEnv('PATHEXT', '.CMD;.EXE')
    } else {
      const fakeWhich = join(binDir, 'which')
      await writeFile(fakeWhich, `#!/bin/sh\necho ran > "${sentinel}"\nexit 1\n`)
      await chmod(fakeWhich, 0o755)
    }
    vi.stubEnv('PATH', `${binDir}${delimiter}${process.env.PATH ?? ''}`)

    const { extractOAuthClientCredentials } = await import('./gemini-cli-oauth-extractor')
    expect(await extractOAuthClientCredentials()).toEqual({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret'
    })
    await expect(readFile(sentinel, 'utf8')).rejects.toThrow()
  })
})
