import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveOpenCodeGoApiKey } from './opencode-go-api-key-source'

let dir = ''

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

it('reads an OpenCode auth.json saved with a UTF-8 BOM', async () => {
  dir = await mkdtemp(join(tmpdir(), 'opencode-auth-'))
  await mkdir(join(dir, 'opencode'))
  await writeFile(
    join(dir, 'opencode', 'auth.json'),
    '\uFEFF{"opencode-go":{"type":"api","key":"saved-go-key"}}'
  )

  expect(
    await resolveOpenCodeGoApiKey({ backend: 'v1', environment: { XDG_DATA_HOME: dir } })
  ).toEqual({ status: 'found', key: 'saved-go-key', tier: 'opencode-auth-file' })
})
