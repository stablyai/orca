import { createHash } from 'node:crypto'
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import type { DeferredStructuredAgentSessionEventSink } from './structured-agent-session-event-sink'

const queues = new Map<string, Promise<void>>()
const failures = new Map<string, unknown>()

function failurePath(directory: string, sessionId: string): string {
  return join(
    directory,
    'journal-write-failures',
    createHash('sha256').update(sessionId).digest('hex')
  )
}

function enqueue<T>(directory: string, sessionId: string, operation: () => Promise<T>): Promise<T> {
  const key = failurePath(directory, sessionId)
  return runKeyedSerializedOperation(queues, key, async () => {
    try {
      return await operation()
    } catch (error) {
      failures.set(key, error)
      throw error
    }
  })
}

function isErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

export function recordStructuredAgentSessionWriteFailure(
  directory: string,
  sessionId: string
): Promise<void> {
  if (!isBotGroupMemberSession(sessionId)) {
    return Promise.resolve()
  }
  return enqueue(directory, sessionId, async () => {
    await mkdir(join(directory, 'journal-write-failures'), { recursive: true })
    await writeFile(failurePath(directory, sessionId), '', { flush: true })
  })
}

function hasWitness(directory: string, sessionId: string, suffix: string): Promise<boolean> {
  const key = failurePath(directory, sessionId)
  return runKeyedSerializedOperation(queues, key, async () => {
    if (failures.has(key)) {
      throw failures.get(key)
    }
    return witnessExists(`${key}${suffix}`)
  })
}

async function witnessExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) {
      return false
    }
    throw error
  }
}

export function readStructuredAgentSessionWriteWitness(
  directory: string,
  sessionId: string
): Promise<'failed' | 'unsettled' | null> {
  const key = failurePath(directory, sessionId)
  return runKeyedSerializedOperation(queues, key, async () => {
    if (failures.has(key)) {
      throw failures.get(key)
    }
    if (await witnessExists(key)) {
      return 'failed'
    }
    return (await witnessExists(`${key}.pending`)) ? 'unsettled' : null
  })
}

export function hasStructuredAgentSessionWriteFailure(
  directory: string,
  sessionId: string
): Promise<boolean> {
  return hasWitness(directory, sessionId, '')
}

export function beginStructuredAgentSessionWriteWitness(
  directory: string,
  sessionId: string
): Promise<boolean> {
  return enqueue(directory, sessionId, () => createWitness(directory, sessionId))
}

async function createWitness(directory: string, sessionId: string): Promise<boolean> {
  const path = `${failurePath(directory, sessionId)}.pending`
  await mkdir(join(directory, 'journal-write-failures'), { recursive: true })
  try {
    await writeFile(path, '', { flag: 'wx', flush: true })
    return true
  } catch (error) {
    if (isErrorCode(error, 'EEXIST')) {
      return false
    }
    throw error
  }
}

export function endStructuredAgentSessionWriteWitness(
  directory: string,
  sessionId: string
): Promise<void> {
  return enqueue(directory, sessionId, () => unlink(`${failurePath(directory, sessionId)}.pending`))
}

export function hasUnsettledStructuredAgentSessionWrites(
  directory: string,
  sessionId: string
): Promise<boolean> {
  return hasWitness(directory, sessionId, '.pending')
}

export class StructuredAgentSessionWriteWitness {
  private readonly sessions = new Map<
    string,
    { owned: boolean; active: boolean; failed: boolean; generation: number }
  >()

  constructor(private readonly directory: string) {}

  async eventSinkFor(
    sessionId: string,
    sinks: {
      current: () => DeferredStructuredAgentSessionEventSink | undefined
      mint: () => DeferredStructuredAgentSessionEventSink
      install: (sink: DeferredStructuredAgentSessionEventSink) => void
    }
  ): Promise<DeferredStructuredAgentSessionEventSink> {
    const existing = sinks.current()
    if (existing) {
      return existing
    }
    const created = sinks.mint()
    await this.begin(sessionId)
    const concurrent = sinks.current()
    if (concurrent) {
      created.close()
      return concurrent
    }
    sinks.install(created)
    return created
  }

  async beginAttempt(
    sessionId: string,
    sink: DeferredStructuredAgentSessionEventSink,
    current: () => boolean
  ): Promise<(() => Promise<void>) | null> {
    const generation = await this.begin(sessionId)
    return generation === null ? null : () => this.end(sessionId, sink, current, generation)
  }

  begin(sessionId: string): Promise<number | null> {
    if (!isBotGroupMemberSession(sessionId)) {
      return Promise.resolve(null)
    }
    let witness = this.sessions.get(sessionId)
    if (!witness) {
      witness = { owned: false, active: false, failed: false, generation: 0 }
      this.sessions.set(sessionId, witness)
    }
    witness.generation++
    const current = witness
    const generation = witness.generation
    return enqueue(this.directory, sessionId, async () => {
      if (!current.active) {
        current.owned = await createWitness(this.directory, sessionId)
        current.active = true
        return current.owned ? generation : null
      }
      return null
    }).catch((error: unknown) => {
      current.failed = true
      throw error
    })
  }

  fail(sessionId: string): void {
    const witness = this.sessions.get(sessionId)
    if (witness) {
      witness.failed = true
    }
  }

  async end(
    sessionId: string,
    sink: DeferredStructuredAgentSessionEventSink | undefined,
    current: () => boolean,
    expectedGeneration?: number
  ): Promise<void> {
    const witness = this.sessions.get(sessionId)
    if (!witness || !sink) {
      return
    }
    const generation = expectedGeneration ?? witness.generation
    const written = await sink.sink.written?.()
    if (written?.ok) {
      await enqueue(this.directory, sessionId, async () => {
        if (
          current() &&
          witness.active &&
          witness.owned &&
          !witness.failed &&
          witness.generation === generation
        ) {
          await unlink(`${failurePath(this.directory, sessionId)}.pending`)
          witness.active = false
          if (witness.generation === generation) {
            this.sessions.delete(sessionId)
          }
        }
      })
    } else {
      witness.failed = true
    }
  }
}
