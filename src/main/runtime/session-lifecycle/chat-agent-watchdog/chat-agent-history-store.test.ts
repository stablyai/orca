import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ChatAgentHistoryStore } from './chat-agent-history-store'

let dir = ''

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

it('retries a failed retention write once the disk recovers', async () => {
  dir = await mkdtemp(join(tmpdir(), 'chat-agent-history-'))
  const store = new ChatAgentHistoryStore(dir)
  const target = join(dir, 'chat-agent-history.json')
  await store.put('open', { sessionId: 's1', text: 'kept', savedAt: 10 })
  await store.put('closed', { sessionId: 's2', text: 'dropped', savedAt: 10 })
  // A directory at the temp path makes the write fail on every platform.
  const temp = `${target}.${process.pid}.tmp`
  await mkdir(temp)
  await store.retain(new Set(['open']), 0)
  expect(Object.keys(JSON.parse(await readFile(target, 'utf8')))).toEqual(['open', 'closed'])
  await rm(temp, { recursive: true })
  await store.retain(new Set(['open']), 0)
  expect(Object.keys(JSON.parse(await readFile(target, 'utf8')))).toEqual(['open'])
})
