import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createDeferredStructuredAgentSessionEventSink } from './structured-agent-session-event-sink'
import {
  beginStructuredAgentSessionWriteWitness,
  endStructuredAgentSessionWriteWitness,
  hasStructuredAgentSessionWriteFailure,
  hasUnsettledStructuredAgentSessionWrites,
  readStructuredAgentSessionWriteWitness,
  recordStructuredAgentSessionWriteFailure,
  StructuredAgentSessionWriteWitness
} from './structured-agent-session-write-failure'

const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000001'

it('serializes witness mutations and reads, and fails closed if a mutation fails', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-write-witness-'))
  try {
    const begin = beginStructuredAgentSessionWriteWitness(directory, sessionId)
    const failure = recordStructuredAgentSessionWriteFailure(directory, sessionId)
    const end = endStructuredAgentSessionWriteWitness(directory, sessionId)
    const failureRead = hasStructuredAgentSessionWriteFailure(directory, sessionId)
    const pendingRead = hasUnsettledStructuredAgentSessionWrites(directory, sessionId)
    await expect(begin).resolves.toBe(true)
    await Promise.all([failure, end])
    await expect(failureRead).resolves.toBe(true)
    await expect(pendingRead).resolves.toBe(false)

    const badDirectory = join(directory, 'file')
    await writeFile(badDirectory, '')
    const rejected = recordStructuredAgentSessionWriteFailure(badDirectory, sessionId)
    const read = readStructuredAgentSessionWriteWitness(badDirectory, sessionId)
    await expect(rejected).rejects.toThrow()
    await expect(read).rejects.toThrow()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('does not let an older drain remove a newer sink witness', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-write-witness-'))
  const witness = new StructuredAgentSessionWriteWitness(directory)
  const sink = createDeferredStructuredAgentSessionEventSink({
    sessionId,
    logger: { warn: () => {}, error: () => {} }
  })
  let release = () => {}
  const stopped = new Promise<void>((resolve) => {
    release = resolve
  })
  sink.sink.written = async () => {
    await stopped
    return { ok: true }
  }
  try {
    const firstBegin = witness.begin(sessionId)
    const oldEnd = witness.end(sessionId, sink, () => true)
    const nextBegin = witness.begin(sessionId)
    release()
    await Promise.all([firstBegin, nextBegin, oldEnd])
    await expect(hasUnsettledStructuredAgentSessionWrites(directory, sessionId)).resolves.toBe(true)
    await Promise.all([
      witness.end(sessionId, sink, () => true),
      witness.end(sessionId, sink, () => true)
    ])
    await expect(hasUnsettledStructuredAgentSessionWrites(directory, sessionId)).resolves.toBe(
      false
    )
  } finally {
    release()
    await rm(directory, { recursive: true, force: true })
  }
})

it('shares one sink when concurrent creation waits for the witness', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-write-witness-'))
  const witness = new StructuredAgentSessionWriteWitness(directory)
  let current: ReturnType<typeof createDeferredStructuredAgentSessionEventSink> | undefined
  const sinks = {
    current: () => current,
    mint: () =>
      createDeferredStructuredAgentSessionEventSink({
        sessionId,
        logger: { warn: () => {}, error: () => {} }
      }),
    install: (sink: ReturnType<typeof createDeferredStructuredAgentSessionEventSink>) => {
      current = sink
    }
  }
  try {
    const [first, second] = await Promise.all([
      witness.eventSinkFor(sessionId, sinks),
      witness.eventSinkFor(sessionId, sinks)
    ])
    expect(first).toBe(second)
    await expect(hasUnsettledStructuredAgentSessionWrites(directory, sessionId)).resolves.toBe(true)
    await witness.end(sessionId, first, () => true)
    await expect(hasUnsettledStructuredAgentSessionWrites(directory, sessionId)).resolves.toBe(
      false
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
