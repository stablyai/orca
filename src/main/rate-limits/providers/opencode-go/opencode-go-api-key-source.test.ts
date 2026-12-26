import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveOpenCodeGoApiKey } from './opencode-go-api-key-source'

let dir = ''

afterEach(async () => {
  if (dir) {
    await rm(dir, { recursive: true, force: true })
    dir = ''
  }
})

const savedGoKey = JSON.stringify({ 'opencode-go': { type: 'api', key: 'saved-go-key' } })

it('reads the saved OpenCode auth.json when it starts with a UTF-8 BOM', async () => {
  dir = await mkdtemp(join(tmpdir(), 'opencode-auth-'))
  await mkdir(join(dir, 'opencode'), { recursive: true })
  await writeFile(join(dir, 'opencode', 'auth.json'), `\uFEFF${savedGoKey}`)

  const result = await resolveOpenCodeGoApiKey({
    backend: 'v1',
    environment: { XDG_DATA_HOME: dir }
  })

  expect(result).toEqual({ status: 'found', key: 'saved-go-key', tier: 'opencode-auth-file' })
})

it('reads OPENCODE_AUTH_CONTENT when it starts with a UTF-8 BOM', async () => {
  const result = await resolveOpenCodeGoApiKey({
    backend: 'v1',
    environment: {
      XDG_DATA_HOME: '/nonexistent/opencode-data',
      OPENCODE_AUTH_CONTENT: `\uFEFF${savedGoKey}`
    }
  })

  expect(result).toEqual({ status: 'found', key: 'saved-go-key', tier: 'opencode-auth-content' })
})
