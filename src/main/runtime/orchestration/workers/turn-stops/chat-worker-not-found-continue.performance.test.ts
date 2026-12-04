import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openJournalDatabase } from '../../../../native-chat/agent-session-journal/database/journal-database'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import {
  createSupervisedHarness,
  disposeSupervisedHarnesses
} from './chat-worker-not-found-continue.test-fixture'

const tempDirs: string[] = []

afterEach(async () => {
  await disposeSupervisedHarnesses()
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Antigravity 404 auto-continue zero hot-path performance contract', () => {
  it('adds zero journal tables, indexes, or triggers and zero hot-path overhead on ordinary sends and nonmatching errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-404-perf-'))
    tempDirs.push(dir)
    const { db } = openJournalDatabase(join(dir, 'journal.sqlite'))
    try {
      const schemaObjects = db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'trigger')")
        .all()
        .map((row) => String(row.name))
      expect(schemaObjects).not.toContain('journal_waiting_cards')
      expect(schemaObjects).not.toContain('journal_submission_tags')
      expect(
        schemaObjects.filter(
          (name) => name.includes('waiting_cards') || name.includes('submission_tag')
        )
      ).toEqual([])
    } finally {
      db.close()
    }

    // Nonmatching worker errors incur zero host.send calls.
    const h = await createSupervisedHarness()
    const sendSpy = vi.spyOn(h.host, 'send')
    const nonMatching = await h.appendFailedTurn('turn-other', 'Connection timed out')
    await escalateChatWorkerError(nonMatching.failure, h.deps)
    expect(sendSpy).not.toHaveBeenCalled()
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['escalation'])

    // Ordinary send admission succeeds cleanly without touching any side tables.
    const ordinary = await h.rig.send('ordinary user message').result
    expect(ordinary.ok).toBe(true)
  })
})
