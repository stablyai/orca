import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../../../../orchestration/db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../../../../orchestration/db/reader-worker/orchestration-reader-protocol'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

describe('orchestration.inbox --terminal names the Run and Dispatch mailboxes holding the mail', () => {
  const harness = createOrchestrationRpcHarness()
  let dir: string
  let filename: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'orca-inbox-other-mailboxes-'))
    filename = path.join(dir, 'orchestration.db')
    // The thread boundary without the thread: the reader's own read-only connection.
    vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (_connection, read, args) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `read` and `args` arrive as one correlated pair.
      const request = { id: 1, path: filename, read, args } as OrchestrationReaderRequest
      const response = structuredClone(handleOrchestrationRead(request))
      if (!response.ok) {
        throw new Error(response.error)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader answers `read` with its own value type.
      return response.value as never
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    closeOrchestrationReader()
    harness.cleanup()
    rmSync(dir, { recursive: true, force: true })
  })

  it('finds a retained receipt beyond the inbox page without crossing Run or mailbox boundaries', async () => {
    const { db, ctx, activeRunId } = harness.setup(true, null, filename)
    const to = `run:${activeRunId}`
    const mail = { runId: activeRunId, from: 'term_worker', to }
    const report = db.messages.insertMessage({ ...mail, subject: 'original', body: 'evidence' })
    for (let i = 0; i < 21; i++) {
      db.messages.insertMessage({ ...mail, subject: 'later' })
    }
    const lookup = { id: report.id, run: activeRunId }
    await expect(harness.call('orchestration.inbox', lookup, ctx)).resolves.toMatchObject({
      count: 1,
      messages: [{ id: report.id, body: 'evidence' }]
    })
    const other = db.runs.createRun({
      objective: 'Other',
      coordinatorHandle: 'term_other',
      coordinatorPaneKey: null
    })
    for (const filter of [
      { run: other.id },
      { terminal: 'term_coord' },
      { id: 'msg_missing' },
      { pendingQuestions: true }
    ]) {
      await expect(
        harness.call('orchestration.inbox', { ...lookup, ...filter }, ctx)
      ).resolves.toEqual({ count: 0, messages: [] })
    }
  })

  it('points an empty worker read at its dispatch mailbox and a coordinator read at its run mailbox, and leaves an unknown handle bare', async () => {
    const { db, ctx, activeRunId } = harness.setup(true, null, filename)
    const task = db.tasks.createTask({ spec: 'Do the work' })
    await harness.call('orchestration.dispatch', { task: task.id, to: 'term_worker' }, ctx)
    const dispatch = db.dispatchLookup.getActiveDispatchForIdentity('term_worker')
    expect(dispatch?.task_id).toBe(task.id)

    db.messages.insertMessage({
      from: 'term_helper',
      to: `dispatch:${dispatch?.id}`,
      subject: 'for worker'
    })
    db.messages.insertMessage({
      from: 'term_helper',
      to: `run:${activeRunId}`,
      subject: 'for coordinator'
    })

    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_worker' }, ctx)
    ).resolves.toEqual({
      messages: [],
      count: 0,
      otherMailboxes: [`dispatch:${dispatch?.id}`]
    })
    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_coord' }, ctx)
    ).resolves.toEqual({
      messages: [],
      count: 0,
      otherMailboxes: [`run:${activeRunId}`]
    })
    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_coord', run: activeRunId }, ctx)
    ).resolves.toEqual({ messages: [], count: 0, otherMailboxes: [`run:${activeRunId}`] })
    const otherRun = db.runs.createRun({
      objective: 'Other',
      coordinatorHandle: 'term_other',
      coordinatorPaneKey: 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    })
    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_coord', run: otherRun.id }, ctx)
    ).resolves.toEqual({ messages: [], count: 0 })
    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_nobody' }, ctx)
    ).resolves.toEqual({ messages: [], count: 0 })
  })
})
