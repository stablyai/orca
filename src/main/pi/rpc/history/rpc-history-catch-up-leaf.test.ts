import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import type { PiRpcConnection } from '../rpc-session'
import { resolvePiTurnLeaf } from './rpc-history-catch-up'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function transcript(ids: readonly string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-pi-turn-leaf-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'session.jsonl')
  const lines = ids.map((id) => `${JSON.stringify({ type: 'message', id, parentId: null })}\n`)
  await writeFile(file, lines.join(''))
  return file
}

type Request = Pick<PiRpcConnection, 'request'>['request']

/** Records each `get_entries` since value so tests can assert which reads happened. */
function recordingRequest(
  answer: (since: string | null) => Promise<unknown>
): { request: Request; reads: (string | null)[] } {
  const reads: (string | null)[] = []
  return {
    reads,
    request: async (command, params) => {
      if (command !== 'get_entries') {
        throw new Error(`unexpected command: ${command}`)
      }
      const rawSince = params?.since
      const since = typeof rawSince === 'string' ? rawSince : null
      reads.push(since)
      return answer(since)
    }
  }
}

function logger() {
  return recordingStructuredAgentSessionLogger().logger
}

describe('Pi turn leaf resolution', () => {
  it('returns the RPC leaf without reading the transcript tail', async () => {
    const { request, reads } = recordingRequest(async () => ({ entries: [], leafId: 'leaf-live' }))
    const leaf = await resolvePiTurnLeaf({
      connection: { request },
      sessionId: 'session-1',
      sessionFile: join(tmpdir(), 'missing', 'session.jsonl'),
      since: 'anchor-1',
      logger: logger()
    })

    expect(leaf).toBe('leaf-live')
    expect(reads).toEqual(['anchor-1'])
  })

  it('accepts the tail hint only when the confirming query returns a leaf', async () => {
    const sessionFile = await transcript(['anchor-1', 'leaf-next'])
    const { request, reads } = recordingRequest(async (since) => {
      if (since === 'anchor-1') {
        throw new Error('leaf lookup failed')
      }
      return { entries: [], leafId: 'leaf-next' }
    })

    const leaf = await resolvePiTurnLeaf({
      connection: { request },
      sessionId: 'session-1',
      sessionFile,
      since: 'anchor-1',
      logger: logger()
    })

    expect(leaf).toBe('leaf-next')
    expect(reads).toEqual(['anchor-1', 'leaf-next'])
  })

  it('leaves the turn unanchored when the tail only repeats the previous anchor', async () => {
    const sessionFile = await transcript(['anchor-1'])
    const { request, reads } = recordingRequest(async () => {
      throw new Error('leaf lookup failed')
    })

    const leaf = await resolvePiTurnLeaf({
      connection: { request },
      sessionId: 'session-1',
      sessionFile,
      since: 'anchor-1',
      logger: logger()
    })

    expect(leaf).toBeNull()
    expect(reads).toEqual(['anchor-1'])
  })

  it('leaves the turn unanchored when the tail hint cannot be confirmed', async () => {
    const sessionFile = await transcript(['anchor-1', 'leaf-unconfirmed'])
    const { request } = recordingRequest(async () => {
      throw new Error('leaf lookup failed')
    })

    const leaf = await resolvePiTurnLeaf({
      connection: { request },
      sessionId: 'session-1',
      sessionFile,
      since: 'anchor-1',
      logger: logger()
    })

    expect(leaf).toBeNull()
  })

  it('leaves the turn unanchored when no transcript exists', async () => {
    const { request } = recordingRequest(async () => {
      throw new Error('leaf lookup failed')
    })

    const leaf = await resolvePiTurnLeaf({
      connection: { request },
      sessionId: 'session-1',
      sessionFile: join(tmpdir(), 'orca-pi-turn-leaf-missing', 'session.jsonl'),
      since: 'anchor-1',
      logger: logger()
    })

    expect(leaf).toBeNull()
  })
})
