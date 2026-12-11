import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveSessionFilePath } from '../session-file-resolver'

let root: string | undefined
const originalHome = process.env.TRAECLI_HOME
afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = undefined
  }
  if (originalHome === undefined) {
    delete process.env.TRAECLI_HOME
  } else {
    process.env.TRAECLI_HOME = originalHome
  }
})

it('finds a Trae transcript by id under its own CLI home', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-trae-resolver-'))
  const sessions = join(root, 'sessions')
  await mkdir(sessions)
  const sessionId = '01a17c7f-6f58-7a73-b87a-a8702ff2da17'
  const filePath = join(sessions, `${sessionId}.jsonl`)
  await writeFile(filePath, '')
  process.env.TRAECLI_HOME = root
  expect(await resolveSessionFilePath('trae', sessionId, { strictErrors: true })).toBe(filePath)
})
