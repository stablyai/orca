import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { findBotImportSources } from './bot-import-sources'

let home: string | undefined

afterEach(async () => {
  if (home) {
    await rm(home, { recursive: true, force: true })
    home = undefined
  }
})

async function detectWorkBuddy(layout: (root: string) => Promise<void>) {
  home = await mkdtemp(join(tmpdir(), 'orca-workbuddy-import-'))
  const root = join(home, '.workbuddy')
  await mkdir(root, { recursive: true })
  await layout(root)
  const sources = await findBotImportSources({ home, platform: 'darwin', env: {} }, [])
  return { root, source: sources.find((entry) => entry.app === 'workbuddy') }
}

it('lists a WorkBuddy bot home with its identity name', async () => {
  const { root, source } = await detectWorkBuddy(async (folder) => {
    await writeFile(join(folder, 'SOUL.md'), 'You are Nova.')
    await writeFile(join(folder, 'IDENTITY.md'), '- **Name:** Nova\n')
  })

  expect(source).toMatchObject({
    app: 'workbuddy',
    bots: [{ agent: 'default', name: 'Nova', absolutePath: root }]
  })
  expect(source?.home.endsWith('.workbuddy')).toBe(true)
  expect(source?.bots[0]?.path.endsWith('.workbuddy')).toBe(true)
})

it('ignores a WorkBuddy folder with no bot home', async () => {
  const { source } = await detectWorkBuddy(async () => {})

  expect(source).toBeUndefined()
})
