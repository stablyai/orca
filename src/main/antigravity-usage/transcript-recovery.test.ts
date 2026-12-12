import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as transcriptFs from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { scanAntigravityUsage, type CachedConversation } from './scanner'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'orca-agy-recovery-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const logs = join(root, 'brain', 'session', '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  const scan = (previous: CachedConversation[] = []) =>
    scanAntigravityUsage(
      { roots: [root], listedSlotParents: new Set() },
      [],
      previous,
      () => {},
      async () => {}
    )
  return { logs, file: join(logs, 'transcript.jsonl'), scan }
}

const first = '{"type":"PLANNER_RESPONSE","source":"MODEL","step_index":1,"input_tokens":10}'
const second = '{"type":"PLANNER_RESPONSE","source":"MODEL","step_index":2,"input_tokens":20}'

it('keeps the last complete transcript across an interrupted rewrite', async () => {
  const { file, logs, scan } = fixture()
  writeFileSync(file, `${first}\n${second}`)
  utimesSync(file, 2, 2)
  const initial = await scan()
  expect(initial.sessions[0]?.totalTokens).toBe(30)
  writeFileSync(file, `${first}\n${second.slice(0, -1)}`)
  expect((await scan()).sessions[0]?.totalTokens).toBe(10)
  const interrupted = await scan(initial.sources)
  expect(interrupted.sessions[0]?.totalTokens).toBe(30)
  const chunks = join(logs, 'chunks', 'transcript')
  mkdirSync(chunks, { recursive: true })
  const backup = join(chunks, '1.jsonl')
  writeFileSync(backup, second)
  utimesSync(backup, 1, 1)
  expect((await scan(interrupted.sources)).sessions[0]?.totalTokens).toBe(30)
  utimesSync(backup, 3, 3)
  const recovered = await scan(interrupted.sources)
  expect(recovered.sessions[0]?.totalTokens).toBe(20)
  writeFileSync(file, first)
  expect((await scan(recovered.sources)).sessions[0]?.totalTokens).toBe(10)
})

it('retains a fallback chunk series on I/O failure and releases it on confirmed removal', async () => {
  const { file, logs, scan } = fixture()
  const chunks = join(logs, 'chunks', 'transcript')
  mkdirSync(chunks, { recursive: true })
  writeFileSync(file, '{')
  writeFileSync(join(chunks, '1.jsonl'), first)
  const initial = await scan()
  expect(initial.sessions[0]?.totalTokens).toBe(10)
  const list = transcriptFs.wslGatedReaddir
  const fault = vi
    .spyOn(transcriptFs, 'wslGatedReaddir')
    .mockImplementation(async (path, ...args) => {
      if (path === chunks) {
        throw Object.assign(new Error('I/O error'), { code: 'EIO' })
      }
      return list(path, ...args)
    })
  const failed = await scan(initial.sources).finally(() => fault.mockRestore())
  expect(failed.sessions[0]?.totalTokens).toBe(10)
  rmSync(join(chunks, '1.jsonl'))
  expect((await scan(failed.sources)).sessions).toEqual([])
})

it('takes the final measurement for a response within a single transcript', async () => {
  const { file, scan } = fixture()
  const row = {
    type: 'PLANNER_RESPONSE',
    source: 'MODEL',
    status: 'DONE',
    response_id: 'r',
    step_index: 1
  }
  writeFileSync(
    file,
    [20, 30].map((output_tokens) => JSON.stringify({ ...row, output_tokens })).join('\n')
  )
  expect((await scan()).sessions).toMatchObject([{ totalTokens: 30, eventCount: 1 }])
})
