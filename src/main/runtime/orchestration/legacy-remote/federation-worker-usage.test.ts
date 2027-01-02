import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import { OrchestrationDb } from '../db/orchestration-db'
import { readThroughReaderEntry } from '../db/reader-worker/orchestration-reader-test-fixture'
import { createRootDispatch } from '../db/root-dispatch-test-fixture'
import { toSqliteUtcTimestamp } from '../db/utc-timestamp'
import { unavailableAgentUsage } from '../../../usage/agent-window/agent-window-usage'
import { collectAttachmentUsage, federatedAttachmentRanAgent } from './federation-worker-usage'

describe('a paired-server worker attachment', () => {
  it('reads usage only when an agent took the brief, even if a failed start kept its worktree', () => {
    const worktree = 'repo-1::/home/user/repo'
    expect(
      federatedAttachmentRanAgent({ state: 'succeeded', stage: 'settled', worktree_id: worktree })
    ).toBe(true)
    // Failed after the brief: its turns ran.
    expect(
      federatedAttachmentRanAgent({
        state: 'failed',
        stage: 'process_stopped',
        worktree_id: worktree
      })
    ).toBe(true)
    // Failed before the brief: the worktree holds only earlier sessions.
    expect(
      federatedAttachmentRanAgent({
        state: 'failed',
        stage: 'agent_readiness',
        worktree_id: worktree
      })
    ).toBe(false)
    expect(
      federatedAttachmentRanAgent({ state: 'failed', stage: 'setup_wait', worktree_id: worktree })
    ).toBe(false)
    // The write of the brief itself failed, possibly before any of it went in.
    expect(
      federatedAttachmentRanAgent({
        state: 'failed',
        stage: 'dispatch_input',
        worktree_id: worktree
      })
    ).toBe(false)
    expect(
      federatedAttachmentRanAgent({ state: 'succeeded', stage: 'settled', worktree_id: null })
    ).toBe(false)
  })
})

describe("a paired-server worker's session usage", () => {
  const MINUTE = 60_000
  const completedAt = Date.parse('2026-06-01T12:00:00Z')
  let dir: string
  let db: OrchestrationDb
  let stopReading: () => void
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'orca-federation-worker-usage-'))
    db = new OrchestrationDb(path.join(dir, 'orchestration.db'))
    stopReading = readThroughReaderEntry()
  })
  afterEach(() => {
    stopReading()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const attach = (id: string, handle: string, createdAt: number) =>
    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments (dispatch_id, task_id, home_peer_fingerprint,
           runtime_epoch, state, stage, worktree_id, terminal_handle, created_at)
         VALUES (?, 'task', 'peer-a', 'epoch', 'succeeded', 'settled', 'wt-1', ?, ?)`
      )
      .run(id, handle, toSqliteUtcTimestamp(createdAt))

  it('is unknown when the terminal also served another Dispatch, here or for a home', async () => {
    const inputs: AutomationUsageInput[] = []
    const read = async (id: string) => {
      const attachment = db.remoteAttachments.getRemoteDispatchAttachment(id)
      if (!attachment) {
        throw new Error('missing attachment')
      }
      const usage = await collectAttachmentUsage(
        db,
        {
          claudeUsage: {
            getAutomationRunUsage: async (input) => {
              inputs.push(input)
              return { ...unavailableAgentUsage(1, 'claude', null, ''), status: 'known' }
            }
          },
          codexUsage: null
        },
        attachment,
        { agent: 'claude', startedAt: completedAt - 10 * MINUTE, completedAt }
      )
      return usage.unavailableReason ?? usage.status
    }
    const started = completedAt - 10 * MINUTE
    attach('ctx-alone', 'term_alone', started)
    // Reused only after the session meter's tail, so this window never held the later turns.
    attach('ctx-later', 'term_later', started)
    attach('ctx-later-next', 'term_later', completedAt + 60 * MINUTE)
    attach('ctx-reused', 'term_reused', started)
    attach('ctx-reused-next', 'term_reused', completedAt + MINUTE)
    attach('ctx-local', 'term_local', started)
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'local task' })
    const local = createRootDispatch(db, task.id, 'term_local')
    db.db
      .prepare('UPDATE dispatch_contexts SET created_at = ? WHERE id = ?')
      .run(toSqliteUtcTimestamp(started - MINUTE), local.id)

    expect(await read('ctx-alone')).toBe('known')
    expect(await read('ctx-later')).toBe('known')
    expect(await read('ctx-reused')).toBe('ambiguous_session')
    expect(await read('ctx-local')).toBe('ambiguous_session')
    // A scan from before the settle delay may lack the worker's last turn.
    expect(inputs[0]?.scanStartedAfter).toBe(completedAt + 90_000)
  })
})
