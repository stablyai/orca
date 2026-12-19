import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readEngineToken } from './engine-token'

describe.skipIf(process.platform === 'win32')('readEngineToken', () => {
  let folder = ''
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'quibo-engine-token-'))
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))

  it('refuses a token file that others can read', async () => {
    const file = join(folder, 'token')
    await writeFile(file, 'secret\n')
    await chmod(file, 0o644)
    await expect(readEngineToken(file)).rejects.toThrow('chmod 600')
    await chmod(file, 0o600)
    await expect(readEngineToken(file)).resolves.toBe('secret')
  })
})
