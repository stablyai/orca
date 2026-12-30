import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, expect, it, vi } from 'vitest'
import { observeDshSessionLog } from './dsh-session-log-observer'
import type * as LogTail from './dsh-session-log-tail'

const ID = '11111111-1111-4111-8111-111111111111'
const reads = vi.hoisted(() => ({ open: 0 }))
vi.mock('./dsh-session-log-tail', async (original) => {
  const module = await original<typeof LogTail>()
  const { read } = module.DshSessionLogTail.prototype
  module.DshSessionLogTail.prototype.read = async function (...input) {
    reads.open += 1
    return read.apply(this, input).finally(() => (reads.open -= 1))
  }
  return module
})

let home: string | undefined
afterEach(async () => {
  vi.useRealTimers()
  if (home) {
    await rm(home, { recursive: true, force: true })
  }
})

const frame = (record: object) => zstdCompressSync(`${JSON.stringify(record)}\n`)

it('misses no work written while it looks for it in a chat nobody sees', async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-look-')))
  const folder = join(home, 'sessions', 'project', ID)
  const log = join(folder, 'session.v4.jsonl.zstd')
  await mkdir(folder, { recursive: true })
  await writeFile(log, frame({ type: 'session', seq: 0, time: 0 }))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: 1_000_000 })
  const start = Date.now()
  const emit = vi.fn()
  const observer = observeDshSessionLog({
    launch: { args: [], env: { DSH_HOME: home }, cwd: '' },
    providerSessionId: ID,
    emit,
    now: Date.now,
    shown: () => false
  })!
  const runTo = async (seconds: number) => {
    while (Date.now() < start + seconds * 1_000) {
      vi.advanceTimersByTime(250)
      do {
        await new Promise((resolve) => setImmediate(resolve))
      } while (reads.open > 0)
    }
  }
  const startWork = () => observer.observeUpdate({ sessionUpdate: 'tool_call', title: 'workflow' })

  startWork()
  await runTo(4)
  startWork()
  await runTo(22)
  const goal = { id: 'g', objective: 'Move the callers', phase: 'active' }
  await appendFile(log, frame({ type: 'goal/change', seq: 1, time: 1, data: { goal } }))
  await runTo(40)
  observer.dispose()
  expect(emit).toHaveBeenCalledTimes(1)
})
