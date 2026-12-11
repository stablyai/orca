import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { writeCodexHistoryFixture } from '../native-chat/agent-session-journal/history-import/codex-history-test-fixture'
import { parseTraeSessionFile } from './trae-session-parser'

const PARENT = '01a17c7f-6f58-7a73-b87a-a8702ff2da18'
const CHILD = '01a17c7f-6f58-7a73-b87a-a8702ff2da17'
let account: string | undefined
const originalHome = process.env.TRAECLI_HOME
afterEach(async () => {
  if (account) {
    await rm(account, { recursive: true, force: true })
    account = undefined
  }
  if (originalHome === undefined) {
    delete process.env.TRAECLI_HOME
  } else {
    process.env.TRAECLI_HOME = originalHome
  }
})

async function childSession(withRollback: boolean) {
  account = await mkdtemp(join(tmpdir(), 'orca-trae-parser-'))
  const store = join(account, 'sessions')
  await mkdir(store)
  process.env.TRAECLI_HOME = account
  const parent = await writeCodexHistoryFixture(store, PARENT, ['Earlier request'])
  const child = await writeCodexHistoryFixture(store, CHILD, ['Later request'], parent.position)
  if (withRollback) {
    const records = [
      ...child.records,
      {
        type: 'event_msg',
        payload: { type: 'thread_rolled_back', thread_id: CHILD, num_turns: 1 },
        timestamp: '2026-10-27T00:00:01.000Z',
        ordinal: child.position.end_ordinal_exclusive
      }
    ]
    await writeFile(
      child.filePath,
      `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
    )
  }
  const stat = await readFile(child.filePath, 'utf8')
  return parseTraeSessionFile(
    {
      path: child.filePath,
      mtimeMs: 1_800_000_000_000,
      modifiedAt: '2027-01-15T08:00:00.000Z',
      sizeBytes: Buffer.byteLength(stat)
    },
    'linux'
  )
}

it('includes inherited turns from a forked Trae transcript', async () => {
  const session = await childSession(false)
  expect(session?.sessionId).toBe(CHILD)
  expect(session?.previewMessages.map((message) => message.text)).toEqual([
    'Earlier request',
    'Earlier request answer',
    'Later request',
    'Later request answer'
  ])
})

it('drops turns that the forked child rolled back without dropping inherited turns', async () => {
  const session = await childSession(true)
  expect(session?.previewMessages.map((message) => message.text)).toEqual([
    'Earlier request',
    'Earlier request answer'
  ])
})

it('uses the enclosing sessions store for nested transcripts', async () => {
  account = await mkdtemp(join(tmpdir(), 'orca-trae-nested-'))
  const root = account
  const store = join(root, 'sessions')
  await mkdir(store)
  process.env.TRAECLI_HOME = root
  const parent = await writeCodexHistoryFixture(store, PARENT, ['Earlier request'])
  const child = await writeCodexHistoryFixture(store, CHILD, ['Later request'], parent.position)
  const nested = join(store, '2026', '12', '02')
  await mkdir(nested, { recursive: true })
  const nestedPath = join(nested, basename(child.filePath))
  await rename(child.filePath, nestedPath)
  const stat = await readFile(nestedPath, 'utf8')
  const session = await parseTraeSessionFile(
    {
      path: nestedPath,
      mtimeMs: 1_800_000_000_000,
      modifiedAt: '2027-01-15T08:00:00.000Z',
      sizeBytes: Buffer.byteLength(stat)
    },
    'linux'
  )
  expect(session?.accountHome).toEqual({ variable: 'TRAECLI_HOME', path: root })
  expect(session?.resumeCommand).toContain(`TRAECLI_HOME='${root}'`)
  expect(session?.previewMessages.map((message) => message.text)).toEqual([
    'Earlier request',
    'Earlier request answer',
    'Later request',
    'Later request answer'
  ])
})
