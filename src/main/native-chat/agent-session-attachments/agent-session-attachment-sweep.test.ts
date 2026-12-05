// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { JournalSqlDatabase } from '../agent-session-journal/database/journal-sql-database'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../agent-session-journal/journal-sql-worker-bundle.test-fixture'
import { structuredAgentSessionAttachmentSweepFacts } from '../../runtime/agent-session/installation/structured-agent-session-attachment-sweep'
import {
  AGENT_SESSION_ATTACHMENT_PART_FILE,
  agentSessionAttachmentStoreRoot
} from './agent-session-attachment-references'
import { AgentSessionAttachmentStore } from './agent-session-attachment-store'
import {
  UNCLAIMED_ATTACHMENT_MAX_AGE_MS,
  startAgentSessionAttachmentSweeps,
  sweepAgentSessionAttachments
} from './agent-session-attachment-sweep'

const NOW = 1_750_000_000_000
const KEPT = '0b6f8a52-4a3e-4c4e-9a59-1d5d1f2b8c01'
const ORPHAN = '7c2d9e10-3f4a-4b5c-8d6e-2f1a0b9c8d02'

async function withSweep(
  run: (database: JournalSqlDatabase, store: AgentSessionAttachmentStore) => Promise<void>
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-attachment-sweep-'))
  const database = await JournalSqlDatabase.open(root, {
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: () => {}
  })
  try {
    const store = new AgentSessionAttachmentStore(agentSessionAttachmentStoreRoot(root), {
      hasSession: () => true
    })
    await run(database, store)
  } finally {
    await database.close()
    await rm(root, { recursive: true, force: true })
  }
}

async function upload(store: AgentSessionAttachmentStore, id: string, name: string) {
  const dir = join(store.rootDir, id)
  await mkdir(dir, { recursive: true })
  const path = join(dir, name)
  await writeFile(path, 'bytes')
  await utimes(dir, new Date(0), new Date(0))
  return path
}

it.each(['stored', 'part-only', 'resumed'])(
  'stops a %s removal admitted by the writer',
  async (shape) => {
    await withSweep(async (database, store) => {
      const path = await upload(
        store,
        KEPT,
        shape === 'part-only' ? AGENT_SESSION_ATTACHMENT_PART_FILE : 'shot.png'
      )
      const facts = structuredAgentSessionAttachmentSweepFacts(database)
      if (shape === 'resumed') {
        expect(await facts.legacyCustodyKnown()).toBe(true)
        expect(await facts.candidate(KEPT, NOW, true)).toBe('unclaimed')
        await facts.endLegacyCustody(false)
      }
      let stopped = false
      await sweepAgentSessionAttachments(
        store,
        {
          ...facts,
          candidate: async (id, now, mark) => {
            const result = await facts.candidate(id, now, mark)
            stopped = true
            return result
          },
          resume: async (id) => {
            const result = await facts.resume(id)
            stopped = true
            return result
          }
        },
        NOW,
        () => stopped
      )
      expect(await readFile(path, 'utf8')).toBe('bytes')
      expect(await facts.listBeingSwept()).toEqual(shape === 'part-only' ? [] : [KEPT])
    })
  }
)

it('rejects a required claim after marking and reaps the upload on the next sweep', async () => {
  await withSweep(async (database, store) => {
    const path = await upload(store, ORPHAN, 'shot.png')
    const facts = structuredAgentSessionAttachmentSweepFacts(database)
    expect(await facts.legacyCustodyKnown()).toBe(true)
    expect(await facts.candidate(ORPHAN, NOW, true)).toBe('unclaimed')
    await expect(
      database.effects([
        {
          kind: 'claim',
          claim: {
            sessionId: 'chat',
            required: true,
            body: { kind: 'message', role: 'user', blocks: [{ type: 'image-ref', path }] },
            now: NOW
          }
        }
      ])
    ).rejects.toThrow('A referenced chat attachment is no longer stored on this host.')
    await facts.endLegacyCustody(false)
    await sweepAgentSessionAttachments(store, facts, NOW)
    expect(await readdir(dirname(dirname(path)))).toEqual([])
    expect(await facts.listBeingSwept()).toEqual([])
  })
})

it('preserves unclaimed stored drafts within the 7-day window and sweeps older ones', async () => {
  expect(UNCLAIMED_ATTACHMENT_MAX_AGE_MS).toBe(7 * 24 * 60 * 60 * 1000)
  await withSweep(async (database, store) => {
    const sixDaysOld = await upload(store, KEPT, 'draft.png')
    const pastSevenDays = await upload(store, ORPHAN, 'stale.png')
    const sixDaysAgo = new Date(NOW - 6 * 24 * 60 * 60 * 1000)
    const pastWindow = new Date(NOW - UNCLAIMED_ATTACHMENT_MAX_AGE_MS - 1_000)
    await utimes(dirname(sixDaysOld), sixDaysAgo, sixDaysAgo)
    await utimes(dirname(pastSevenDays), pastWindow, pastWindow)

    const facts = structuredAgentSessionAttachmentSweepFacts(database)
    const result = await sweepAgentSessionAttachments(store, facts, NOW)
    expect(result.removed).toEqual([dirname(pastSevenDays)])
    expect(await readFile(sixDaysOld, 'utf8')).toBe('bytes')
    expect(await readdir(store.rootDir)).toEqual([KEPT])
  })
})

it('skips custody writer IPC across idle 6-hour sweeps and admits once when work appears', async () => {
  await withSweep(async (database, store) => {
    const writerSweepOps: string[] = []
    const originalEffects = database.effects.bind(database)
    vi.spyOn(database, 'effects').mockImplementation((effects) => {
      for (const effect of effects) {
        if (effect.kind === 'sweep') {
          writerSweepOps.push(effect.operation.kind)
        }
      }
      return originalEffects(effects)
    })

    const facts = structuredAgentSessionAttachmentSweepFacts(database)
    let passDone = Promise.withResolvers<void>()
    const closed = Promise.withResolvers<void>()
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    const sweeper = startAgentSessionAttachmentSweeps(
      store,
      {
        ...facts,
        endLegacyCustody: async (unknown) => {
          await facts.endLegacyCustody(unknown)
          closed.resolve()
        },
        pruneClaims: async (stopped, admitCustody) => {
          const result = await facts.pruneClaims(stopped, admitCustody)
          passDone.resolve()
          return result
        }
      },
      {
        initialDelayMs: 0,
        intervalMs: 6 * 60 * 60 * 1000,
        onError: (error) => passDone.reject(error)
      }
    )
    try {
      const waitPass = async () => {
        await passDone.promise
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      vi.advanceTimersByTime(0)
      await waitPass()
      for (let pass = 0; pass < 2; pass++) {
        passDone = Promise.withResolvers<void>()
        vi.advanceTimersByTime(6 * 60 * 60 * 1000)
        await waitPass()
      }
      expect(writerSweepOps).toEqual([])

      await upload(store, ORPHAN, 'orphan.png')
      passDone = Promise.withResolvers<void>()
      vi.advanceTimersByTime(6 * 60 * 60 * 1000)
      await waitPass()
      await closed.promise
    } finally {
      sweeper.stop()
      vi.useRealTimers()
    }
    expect(writerSweepOps.filter((kind) => kind === 'legacy-custody-gate')).toHaveLength(1)
    expect(writerSweepOps.filter((kind) => kind === 'legacy-custody-end')).toHaveLength(1)
    expect(await readdir(store.rootDir)).toEqual([])
  })
})

it('keeps an unclaimed upload at exactly 7 days and lets it go 1 ms later', async () => {
  await withSweep(async (database, store) => {
    const atLimit = await upload(store, KEPT, 'limit.png')
    const justPast = await upload(store, ORPHAN, 'past.png')
    const limit = new Date(NOW - UNCLAIMED_ATTACHMENT_MAX_AGE_MS)
    const past = new Date(NOW - UNCLAIMED_ATTACHMENT_MAX_AGE_MS - 1)
    await utimes(dirname(atLimit), limit, limit)
    await utimes(dirname(justPast), past, past)

    const result = await sweepAgentSessionAttachments(
      store,
      structuredAgentSessionAttachmentSweepFacts(database),
      NOW
    )

    expect(result.removed).toEqual([dirname(justPast)])
    expect(await readFile(atLimit, 'utf8')).toBe('bytes')
  })
})
