import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readCommandCodeCliCredentials } from './command-code-cli-credentials'

describe('readCommandCodeCliCredentials', () => {
  let dir: string
  let authPath: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cmd-auth-'))
    authPath = join(dir, 'auth.json')
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  it('prefers the environment override over the saved CLI login', async () => {
    await writeFile(authPath, JSON.stringify({ apiKey: 'login-key' }))
    expect(
      await readCommandCodeCliCredentials(authPath, { COMMAND_CODE_API_KEY: ' env-key ' })
    ).toEqual({
      apiKey: 'env-key',
      source: 'environment'
    })
  })

  it('does not fall back to the CLI login when the override is malformed', async () => {
    await writeFile(authPath, JSON.stringify({ apiKey: 'login-key' }))
    expect(
      await readCommandCodeCliCredentials(authPath, { COMMAND_CODE_API_KEY: 'a\nb' })
    ).toBeNull()
  })

  it('reads the CLI login and ignores a missing or malformed file', async () => {
    await writeFile(authPath, JSON.stringify({ apiKey: 'login-key' }))
    expect(await readCommandCodeCliCredentials(authPath, {})).toEqual({
      apiKey: 'login-key',
      source: 'cli-login'
    })
    await writeFile(authPath, '{not json')
    expect(await readCommandCodeCliCredentials(authPath, {})).toBeNull()
    expect(await readCommandCodeCliCredentials(join(dir, 'missing.json'), {})).toBeNull()
  })
})
