import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

let dir = ''

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.resetModules()
  if (dir) {
    await rm(dir, { recursive: true, force: true })
    dir = ''
  }
})

it('reads a Grok auth file saved with a UTF-8 BOM', async () => {
  dir = await mkdtemp(join(tmpdir(), 'grok-auth-'))
  vi.stubEnv('GROK_HOME', dir)
  const auth = {
    'https://auth.x.ai': {
      key: 'grok-token',
      user_id: 'user-1',
      expires_at: '2099-01-01T00:00:00.000Z'
    }
  }
  await writeFile(join(dir, 'auth.json'), `\uFEFF${JSON.stringify(auth)}`)
  const { readGrokAuthSession } = await import('./grok-auth')

  expect(readGrokAuthSession()).toMatchObject({
    status: 'ok',
    session: { accessToken: 'grok-token', userId: 'user-1' }
  })
})
