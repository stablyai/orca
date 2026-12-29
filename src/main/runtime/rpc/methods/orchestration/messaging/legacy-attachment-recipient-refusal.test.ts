// A terminal working another Orca's Task reads only that Task's mail, so mail addressed to its
// handle on this server is refused before any row is written, never stored where nothing reads it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'

const LEGACY = 'term_legacy'
const PLAIN = 'term_plain'
const LEGACY_PANE = 'tab_legacy:33333333-3333-4333-8333-333333333333'
const PLAIN_PANE = 'tab_plain:44444444-4444-4444-8444-444444444444'
const FORMER_PANE = 'tab_former:55555555-5555-4555-8555-555555555555'
const DISPATCH = 'ctx_legacy_home'
const WORKTREE = 'repo::shared'
const REFUSED = { effectsApplied: false }

describe('mail to a terminal working another Orca Task', () => {
  const harness = createOrchestrationRpcHarness()
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let ctx: RpcContext
  let livePanes: Record<string, string>

  afterEach(() => harness.cleanup())

  function setup(): void {
    ;({ db, runtime, ctx } = harness.setup())
    livePanes = {
      term_coord: harness.coordinatorPaneKey,
      [LEGACY]: LEGACY_PANE,
      [PLAIN]: PLAIN_PANE
    }
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation(
      (handle) => livePanes[handle] ?? null
    )
    vi.spyOn(runtime.parts.mail, 'notifyMessageArrived').mockImplementation(() => {})
  }

  function attachLegacy(ready = true): void {
    db.remoteAttachments.createRemoteDispatchAttachment({
      runId: 'run-home',
      dispatchId: DISPATCH,
      taskId: 'task_home',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 1,
      runtimeEpoch: runtime.parts.host.getRuntimeId(),
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: 'attach_request',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'attach_payload'
      }
    })
    db.remoteAuthority.prepareRemoteAttachmentAuthority({
      dispatchId: DISPATCH,
      paneKey: LEGACY_PANE,
      processIncarnation: `runtime_test:${LEGACY}:1`,
      worktreeId: WORKTREE,
      terminalHandle: LEGACY,
      setupState: 'not_applicable',
      effects: [],
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalOwnership: 'created'
    })
    if (ready) {
      db.remoteAuthority.markRemoteAttachmentReady(DISPATCH)
    }
  }

  const mailTo = (handle: string): unknown =>
    db.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE to_handle = ?').get(handle)
  const send = (to: string) =>
    harness.call('orchestration.send', { from: 'term_coord', to, subject: 'hi', body: 'b' }, ctx)

  it('refuses a point send before write, by live pane and by retained handle, until it settles', async () => {
    setup()
    attachLegacy()
    await expect(send(LEGACY)).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: `${LEGACY} is working a Task for another Orca; mail can't reach it there. Message that Task's coordinator. Nothing was sent.`,
      data: REFUSED
    })
    delete livePanes[LEGACY]
    await expect(send(LEGACY)).rejects.toMatchObject({ code: 'capability_unsupported' })
    expect(mailTo(LEGACY)).toEqual({ n: 0 })

    livePanes[LEGACY] = LEGACY_PANE
    db.relayItems.settleRemoteAttachmentInRelayTransaction(DISPATCH, 'succeeded')
    await expect(send(LEGACY)).resolves.toMatchObject({ message: { to_handle: LEGACY } })
  })

  /** Attach the worker once routing has resolved the reply's recipient, before the reply is stored. */
  function attachWhileReplyAwaits(alsoDispatchLocally = false): void {
    let resolved = false
    const owners = db.dispatchLookup.getActiveDispatchMailboxOwners.bind(db.dispatchLookup)
    vi.spyOn(db.dispatchLookup, 'getActiveDispatchMailboxOwners').mockImplementation(
      (handle, paneKey) => {
        resolved ||= handle === LEGACY
        return owners(handle, paneKey)
      }
    )
    const identity = db.dispatchLookup.getActiveDispatchForIdentity.bind(db.dispatchLookup)
    vi.spyOn(db.dispatchLookup, 'getActiveDispatchForIdentity').mockImplementation(
      (handle, paneKey) => {
        if (resolved && !db.remoteAttachments.getRemoteDispatchAttachment(DISPATCH)) {
          attachLegacy()
          if (alsoDispatchLocally) {
            createRootDispatch(
              db,
              db.tasks.createTask({ spec: 'local work' }).id,
              LEGACY,
              LEGACY_PANE
            )
          }
        }
        return identity(handle, paneKey)
      }
    )
  }
  const reply = (id: string) =>
    harness.call('orchestration.reply', { id, from: 'term_coord', body: 'answer' }, ctx)

  it("refuses a reply routed to the sender's former Run once it attached while the reply awaited", async () => {
    setup()
    const former = db.runs.createRun({
      objective: 'Former Run',
      coordinatorHandle: LEGACY,
      coordinatorPaneKey: FORMER_PANE
    })
    const question = db.messages.insertMessage({
      from: LEGACY,
      to: 'term_coord',
      subject: 'q',
      body: '?'
    })
    attachWhileReplyAwaits()
    await expect(reply(question.id)).rejects.toMatchObject({
      code: 'capability_unsupported',
      data: REFUSED
    })
    expect(mailTo(`run:${former.id}`)).toEqual({ n: 0 })
    expect(db.inbox.getMessageById(question.id)?.read).toBeFalsy()
  })
})
