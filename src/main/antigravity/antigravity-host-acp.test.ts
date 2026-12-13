import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { agyUsesApiKey } from './antigravity-host-acp'

let home = ''
afterEach(() => rm(home, { recursive: true, force: true }))

it('reads a BOM-prefixed settings.json without a model provider as no API key', async () => {
  home = await mkdtemp(join(tmpdir(), 'agy-api-key-'))
  const settingsDir = join(home, '.gemini', 'antigravity-cli')
  await mkdir(settingsDir, { recursive: true })
  await writeFile(join(settingsDir, 'settings.json'), '\uFEFF{"model":"gemini-3-pro"}')
  expect(await agyUsesApiKey(home)).toBe(false)
})
