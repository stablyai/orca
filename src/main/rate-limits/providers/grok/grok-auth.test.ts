import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readGrokAuthSession } from './grok-auth'

let dir = ''

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

it('reads a Grok auth file saved with a UTF-8 BOM', async () => {
  dir = await mkdtemp(join(tmpdir(), 'grok-auth-'))
  vi.stubEnv('GROK_HOME', dir)
  await writeFile(
    join(dir, 'auth.json'),
    '\uFEFF{"https://auth.x.ai":{"key":"grok-token","user_id":"user-1"}}'
  )

  expect(readGrokAuthSession()).toMatchObject({
    status: 'ok',
    session: { accessToken: 'grok-token', userId: 'user-1' }
  })
})
