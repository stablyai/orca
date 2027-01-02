import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { mapRuntimeError } from '../../../responses/rpc-response'
import { resolveCheckTerminalHandle } from './resolve-check-handle'
import {
  peerCoordinatorCaller,
  type OrchestrationSessionCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { RuntimeTerminalListResult } from '#shared/terminal/runtime/runtime-terminal-contracts'

const FULL_HANDLE = 'term_9dbcc70b-fe7b-4a92-8a2b-ce95cc74c79c'
const PREFIX_HANDLE = 'term_9dbcc70b-fe7b-4a92'
const PANE_KEY = 'tab_direct:11111111-1111-4111-8111-111111111111'
const SECOND_HANDLE = 'term_9dbcc70b-fe7b-4a92-ffff-000000000002'
const SECOND_PANE_KEY = 'tab_direct:22222222-2222-4222-8222-222222222222'

const CheckReceipt = z.object({
  messages: z.array(z.object({ id: z.string(), subject: z.string() })).default([]),
  count: z.number()
})

function stubTerminalList(
  runtime: ReturnType<ReturnType<typeof createOrchestrationRpcHarness>['setup']>['runtime'],
  handles: string[],
  truncated = false
) {
  return vi.spyOn(runtime.parts.queries, 'listTerminals').mockResolvedValue({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prefix resolution reads only each terminal's handle.
    terminals: handles.map((handle) => ({ handle })) as RuntimeTerminalListResult['terminals'],
    hostScope: { hostIds: ['local'], omittedHostIds: [] },
    topologyRevisions: {},
    totalCount: truncated ? handles.length + 1 : handles.length,
    truncated
  })
}

describe('orchestration.check terminal prefix resolution and direct-mail ack (#17874)', () => {
  const harness = createOrchestrationRpcHarness()

  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('expands a unique live terminal prefix for --peek, --all, and consuming check', async () => {
    const { db, runtime, ctx } = harness.setup(false)
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === FULL_HANDLE ? PANE_KEY : null
    )
    stubTerminalList(runtime, [FULL_HANDLE, 'term_other-1111'])

    const msg = db.messages.insertMessage({
      from: 'term_sender',
      to: FULL_HANDLE,
      subject: 'Prefix ping',
      body: 'Hello via prefix',
      type: 'question'
    })

    const peeked = CheckReceipt.parse(
      await harness.call('orchestration.check', { terminal: PREFIX_HANDLE, peek: true }, ctx)
    )
    expect(peeked).toEqual({ count: 1, messages: [{ id: msg.id, subject: 'Prefix ping' }] })
    expect(db.inbox.getMessageById(msg.id)?.read).toBe(0)

    const all = CheckReceipt.parse(
      await harness.call('orchestration.check', { terminal: PREFIX_HANDLE, all: true }, ctx)
    )
    expect(all).toEqual({ count: 1, messages: [{ id: msg.id, subject: 'Prefix ping' }] })
    expect(db.inbox.getMessageById(msg.id)?.read).toBe(0)

    const consumed = CheckReceipt.parse(
      await harness.call('orchestration.check', { terminal: PREFIX_HANDLE }, ctx)
    )
    expect(consumed).toEqual({ count: 1, messages: [{ id: msg.id, subject: 'Prefix ping' }] })
    expect(db.inbox.getMessageById(msg.id)?.read).toBe(1)
  })

  it('never guesses when a terminal prefix is ambiguous, truncated, or bare', async () => {
    const { db, runtime, ctx } = harness.setup(false)
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === FULL_HANDLE ? PANE_KEY : handle === SECOND_HANDLE ? SECOND_PANE_KEY : null
    )
    const listSpy = stubTerminalList(runtime, [FULL_HANDLE, SECOND_HANDLE])

    const msg = db.messages.insertMessage({
      from: 'term_sender',
      to: FULL_HANDLE,
      subject: 'Private mail',
      body: 'Do not guess',
      type: 'status'
    })

    expect(
      CheckReceipt.parse(
        await harness.call('orchestration.check', { terminal: PREFIX_HANDLE, peek: true }, ctx)
      )
    ).toEqual({ count: 0, messages: [] })
    await expect(
      harness.call('orchestration.check', { terminal: PREFIX_HANDLE }, ctx)
    ).rejects.toMatchObject({ code: 'stable_pane_required' })

    listSpy.mockResolvedValue({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prefix resolution reads only each terminal's handle.
      terminals: [{ handle: FULL_HANDLE }] as RuntimeTerminalListResult['terminals'],
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
      topologyRevisions: {},
      totalCount: 201,
      truncated: true
    })
    expect(
      CheckReceipt.parse(
        await harness.call('orchestration.check', { terminal: PREFIX_HANDLE, peek: true }, ctx)
      )
    ).toEqual({ count: 0, messages: [] })
    await expect(
      harness.call('orchestration.check', { terminal: PREFIX_HANDLE }, ctx)
    ).rejects.toMatchObject({ code: 'stable_pane_required' })

    listSpy.mockResolvedValue({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prefix resolution reads only each terminal's handle.
      terminals: [{ handle: FULL_HANDLE }] as RuntimeTerminalListResult['terminals'],
      hostScope: { hostIds: ['local'], omittedHostIds: [] },
      topologyRevisions: {},
      totalCount: 1,
      truncated: false
    })
    expect(
      CheckReceipt.parse(
        await harness.call('orchestration.check', { terminal: 'term_', peek: true }, ctx)
      )
    ).toEqual({ count: 0, messages: [] })
    expect(db.inbox.getMessageById(msg.id)?.read).toBe(0)

    listSpy.mockRejectedValue(
      new Error('listTerminals must not be called for exact or mailbox handles')
    )
    expect(await resolveCheckTerminalHandle(runtime, FULL_HANDLE)).toBe(FULL_HANDLE)
    expect(await resolveCheckTerminalHandle(runtime, 'run:run-1')).toBe('run:run-1')
    expect(await resolveCheckTerminalHandle(runtime, 'dispatch:dispatch-1')).toBe(
      'dispatch:dispatch-1'
    )
    expect(await resolveCheckTerminalHandle(runtime, 'orca_session_id:sess-1')).toBe(
      'orca_session_id:sess-1'
    )
    expect(await resolveCheckTerminalHandle(runtime, 'bot:ops')).toBe('bot:ops')
  })

  it('skips prefix expansion for peer and session callers so access boundaries hold', async () => {
    const { db, runtime } = harness.setup(false)
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === FULL_HANDLE ? PANE_KEY : null
    )
    stubTerminalList(runtime, [FULL_HANDLE])

    const peerRun = db.peerRuns.admitPeerRun({
      peerFingerprint: 'peer_fp_1',
      peerRun: {
        conversationId: 'conv_peer_1',
        runId: 'run_home_1',
        label: 'Remote Mac'
      }
    })
    const peerCaller = peerCoordinatorCaller(peerRun)
    const secretPeerScopedMail = db.messages.insertMessage({
      runId: peerRun.run_id,
      from: 'term_sender',
      to: FULL_HANDLE,
      subject: 'Local terminal secret',
      body: 'Must not route into peer run via prefix expansion',
      type: 'status'
    })

    const peerResult = CheckReceipt.parse(
      await harness.call(
        'orchestration.check',
        { terminal: PREFIX_HANDLE, peek: true },
        { runtime, orchestrationCaller: peerCaller }
      )
    )
    expect(peerResult).toEqual({ count: 0, messages: [] })
    expect(db.inbox.getMessageById(secretPeerScopedMail.id)).toMatchObject({
      to_handle: FULL_HANDLE,
      read: 0
    })

    const sessionId = testOrcaSessionId('session-caller-boundary')
    const sessionCaller: OrchestrationSessionCaller = {
      address: formatOrcaSessionAddress(sessionId),
      terminalHandle: null,
      paneKey: `chat:${sessionId}`,
      orcaSessionId: sessionId,
      sessionId,
      workspaceId: 'wt_1'
    }
    const unboundDirectMail = db.messages.insertMessage({
      from: 'term_sender',
      to: FULL_HANDLE,
      subject: 'Direct terminal mail',
      body: 'Must not leak to session caller',
      type: 'status'
    })

    const sessionResult = CheckReceipt.parse(
      await harness.call(
        'orchestration.check',
        { terminal: PREFIX_HANDLE, run: 'run_unbound', peek: true },
        { runtime, orchestrationCaller: sessionCaller }
      )
    )
    expect(sessionResult).toEqual({ count: 0, messages: [] })
    expect(db.inbox.getMessageById(unboundDirectMail.id)?.read).toBe(0)
  })

  it('does not redirect a recorded stale worker handle onto another live terminal sharing its prefix', async () => {
    const { db, runtime, ctx } = harness.setup(true)
    const staleWorker = 'term_worker'
    const otherLiveTerminal = 'term_worker_2'
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === 'term_coord'
        ? harness.coordinatorPaneKey
        : handle === otherLiveTerminal
          ? SECOND_PANE_KEY
          : null
    )
    vi.mocked(runtime.parts.records.getTerminalProcessIncarnation).mockImplementation((handle) =>
      handle === otherLiveTerminal ? 'runtime_test:term_worker_2:1' : null
    )
    stubTerminalList(runtime, [otherLiveTerminal])

    const task = db.tasks.createTask({ spec: 'stale worker task' })
    createRootDispatch(db, task.id, staleWorker, PANE_KEY, undefined, 'pty_old:inc_old')
    const otherMail = db.messages.insertMessage({
      from: 'term_sender',
      to: otherLiveTerminal,
      subject: 'Other terminal mail',
      body: 'Must not be read by stale worker',
      type: 'status'
    })

    await expect(
      harness.call('orchestration.check', { terminal: staleWorker, peek: true }, ctx)
    ).rejects.toMatchObject({ code: 'dispatch_inactive' })
    expect(db.inbox.getMessageById(otherMail.id)?.read).toBe(0)
  })

  it('rejects --ack on direct terminal mail with invalid_ack preserved over RPC', async () => {
    const { db, runtime, ctx } = harness.setup(false)
    vi.mocked(runtime.parts.records.getTerminalPaneKey).mockImplementation((handle) =>
      handle === FULL_HANDLE ? PANE_KEY : null
    )
    stubTerminalList(runtime, [FULL_HANDLE])

    db.messages.insertMessage({
      from: 'term_sender',
      to: FULL_HANDLE,
      subject: 'Direct ping',
      body: 'No delivery exists',
      type: 'status'
    })

    let caught: unknown
    try {
      await harness.call(
        'orchestration.check',
        { terminal: PREFIX_HANDLE, ack: 'delivery_fake' },
        ctx
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toMatchObject({
      code: 'invalid_ack',
      data: { effectsApplied: false }
    })

    const rpcFailure = mapRuntimeError('req-1', { runtimeId: 'rt-1' }, caught)
    expect(rpcFailure.error).toMatchObject({
      code: 'invalid_ack',
      data: { effectsApplied: false }
    })
    expect(rpcFailure.error.message).toContain('Direct terminal mail has no Delivery')
  })
})
