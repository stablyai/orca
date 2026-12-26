import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  isCodexAuthFreshForAppServer,
  readCodexBackendTokens,
  readCodexStoredLogin
} from './codex-backend-auth'
import { readCodexUsageLogin } from '../../service/target-usage-login'

function jwt(expSeconds: number): string {
  const encode = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'none' })}.${encode({ exp: expSeconds })}.sig`
}

let dir = ''

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true })
    dir = ''
  }
})

it('reads a Codex auth.json saved with a UTF-8 BOM', async () => {
  dir = await mkdtemp(join(tmpdir(), 'codex-auth-bom-'))
  const accessToken = jwt(Math.floor(Date.now() / 1000) + 3600)
  const auth = {
    last_refresh: new Date().toISOString(),
    tokens: { access_token: accessToken, refresh_token: 'refresh-1', account_id: 'account-1' }
  }
  await writeFile(join(dir, 'auth.json'), `\uFEFF${JSON.stringify(auth)}`)

  await expect(
    readCodexBackendTokens({ codexHomePath: dir }, new AbortController().signal)
  ).resolves.toEqual({ accessToken, accountId: 'account-1' })
  await expect(isCodexAuthFreshForAppServer({ codexHomePath: dir })).resolves.toBe(true)
  await expect(readCodexStoredLogin(dir)).resolves.toContain('account-1')
  await expect(readCodexUsageLogin(dir, new AbortController().signal)).resolves.toEqual(
    expect.any(String)
  )
})
