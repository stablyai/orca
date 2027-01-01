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
import { openRemoteRunLink } from '../../../../orchestration/db/remote-owned/remote-run-links'
import { routeRemoteOwnedCall } from '../../../../orchestration/federation/remote-owned/remote-owned-route'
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

  it('finds one message by id past the newest page, and none for an unknown id', async () => {
    const { db, ctx, activeRunId } = harness.setup(true, null, filename)
    const send = (subject: string) =>
      db.messages.insertMessage({ from: 'term_helper', to: `run:${activeRunId}`, subject })
    const old = send('the one asked for')
    for (let index = 0; index < 25; index += 1) {
      send(`later ${index}`)
    }

    await expect(harness.call('orchestration.inbox', { id: old.id }, ctx)).resolves.toMatchObject({
      messages: [{ id: old.id, subject: 'the one asked for' }],
      count: 1
    })
    await expect(
      harness.call('orchestration.inbox', { id: 'msg_000000000000' }, ctx)
    ).resolves.toEqual({ messages: [], count: 0 })
  })

  it("reads a paired server's question by id here, with that server away", async () => {
    const { db, ctx, activeRunId, runtime } = harness.setup(true, null, filename)
    const link = openRemoteRunLink(db, activeRunId!, {
      environmentId: 'env_box',
      name: 'Box',
      peerFingerprint: 'fp-host',
      homePeerFingerprint: 'fp-home',
      pairingRevision: 1
    })
    const { id } = db.messages.insertMessage({
      from: 'term_remote',
      to: `run:${activeRunId}`,
      subject: 'Question',
      body: 'Old or new bucket?',
      type: 'question'
    })
    db.db
      .prepare(
        `INSERT INTO remote_owned_questions (message_id, conversation_id, run_id, environment_id, dispatch_id)
         VALUES (?, ?, ?, 'env_box', 'ctx_remote')`
      )
      .run(id, link.conversation_id, activeRunId!)

    const method = harness.findMethod('orchestration.inbox')
    const request = { id: 'r', authToken: 't', method: method.name, params: { id } }
    await expect(routeRemoteOwnedCall(runtime, method, request, { id }, ctx)).resolves.toEqual({
      handled: false
    })
    await expect(harness.call(method.name, { id }, ctx)).resolves.toMatchObject({
      messages: [{ id, body: 'Old or new bucket?' }]
    })
  })
})
