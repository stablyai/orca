import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { expect, it, onTestFinished, vi } from 'vitest'
import { decodeCodexTranscriptLine } from '../transcript-decoding/transcript-line-decoders-codex'
import * as transcriptFs from '../transcript-filesystem/wsl-transcript-fs-access'
import { installTranscriptWatcher } from './transcript-watch-engine'

function message(id: string): string {
  const payload = { type: 'agent_message', id, message: id }
  return `${JSON.stringify({ type: 'event_msg', payload })}\n`
}

async function interruptedRead(ids: string[], mode: 'append' | 'snapshot') {
  const dir = await mkdtemp(join(tmpdir(), 'orca-transcript-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'rollout.jsonl')
  const endTurn = '{"type":"event_msg","payload":{"type":"task_complete","turn_id":"turn"}}\n'
  const prefix = `${ids.map(message).join('')}${endTurn}`
  await writeFile(file, `${prefix}${message('later')}`)

  async function* interruptedStream() {
    yield Buffer.from(prefix)
    throw new Error('interrupted read')
  }
  const interrupted = Promise.withResolvers<void>()
  const resumed = Promise.withResolvers<void>()
  const stream = Readable.from(interruptedStream())
  stream.once('close', interrupted.resolve)
  const open = vi.spyOn(transcriptFs, 'openTranscriptReadStream').mockReturnValueOnce(stream)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => {
    vi.useRealTimers()
    open.mockRestore()
  })

  const appended: string[] = []
  const snapshots: string[][] = []
  const turns: string[] = []
  const watcher = await installTranscriptWatcher(file, decodeCodexTranscriptLine, {
    agent: 'codex',
    sessionId: 'example',
    onInitialSnapshot:
      mode === 'append'
        ? undefined
        : (messages, _hasMore, _before, error, lifecycle) => {
            if (error) {
              return
            }
            snapshots.push(messages.map((entry) => entry.id))
            if (lifecycle) {
              turns.push(lifecycle.state)
            }
            resumed.resolve()
          },
    onAppend(messages, lifecycle) {
      appended.push(...messages.map((entry) => entry.id))
      if (lifecycle) {
        turns.push(lifecycle.state)
      }
      if (appended.includes('later')) {
        resumed.resolve()
      }
    }
  })
  onTestFinished(() => watcher?.unsubscribe())
  await vi.advanceTimersToNextTimerAsync()
  await interrupted.promise
  await vi.advanceTimersToNextTimerAsync()
  await resumed.promise
  return { appended, snapshots, turns }
}

it('keeps unflushed rows and completion without replaying a delivered batch on retry', async () => {
  const ids = Array.from({ length: 43 }, (_, index) => String(index + 1))
  const { appended, turns } = await interruptedRead(ids, 'append')
  expect(appended).toEqual([...ids, 'later'])
  expect(turns).toEqual(['completed'])
})

it('retries an interrupted initial read as a complete snapshot', async () => {
  const result = await interruptedRead(['first'], 'snapshot')
  expect(result).toEqual({ snapshots: [['first', 'later']], appended: [], turns: ['completed'] })
})
