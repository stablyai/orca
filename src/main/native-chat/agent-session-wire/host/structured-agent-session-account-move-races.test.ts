import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { bindOrcadStopTerminalAdmission } from '../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { TerminalUpdateAdmission } from '../../../runtime/terminal/stop/terminal-update-admission'
import { StructuredAgentSessionInputNotAdmitted } from '../delivery/structured-agent-session-input-admission'
import {
  ask,
  busy,
  rig,
  setup,
  startCodexTurn
} from './structured-agent-session-manual-account-move.test-fixture'
import {
  HOST_TEST_SESSION as id,
  hostTestOperationId
} from './testing/structured-agent-session-host-test-data.test-fixture'
import { QUEUED_RIG_CALLER } from './testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './testing/structured-agent-session-queued-message-rig-provider.test-fixture'

function stop(
  fields: { turnId?: string; prompt?: { itemId: string; expectedRevision: number } } = {}
) {
  return rig.host.mutations.cancel(QUEUED_RIG_CALLER, {
    ...fields,
    envelope: {
      ...rig.envelope(fields, 'agentSession.cancel', hostTestOperationId()),
      expectedRuntimeFence: rig.store.requireWritableRecord(id).lease.runtimeFence
    }
  })
}

it.each(['free', 'busy'])('Stop beats a queued move on a %s lane', async (lane) => {
  const input = await (await busy())()
  const gate = Promise.withResolvers<void>()
  if (lane === 'busy') {
    void rig.host.serialize(id, () => gate.promise)
  }
  const move = rig.host.moveAccount(input)
  const cancelled = stop(lane === 'busy' ? { turnId: 'work' } : {})
  gate.resolve()
  expect(await move).toEqual({ outcome: 'superseded' })
  expect(await cancelled).toMatchObject({ ok: true, value: { cancelled: true } })
  expect(rig.starts).toHaveBeenCalledTimes(1)
})

it.each(['question', 'approval', 'unnamed', 'named'] as const)(
  'Cancel for %s wins while closing',
  async (kind) => {
    const snapshot = await busy()
    if (kind === 'question' || kind === 'approval') {
      await ask(kind, (await snapshot()).turn!.itemId)
    }
    const input = await snapshot()
    const closing = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<boolean>()
    rig.closeSession.mockImplementationOnce(() => {
      closing.resolve()
      return finish.promise
    })
    const move = rig.host.moveAccount(input)
    await closing.promise
    const itemId = input.turn!.promptIds[0]
    const cancelled = stop(
      itemId
        ? { prompt: { itemId, expectedRevision: 1 } }
        : kind === 'named'
          ? { turnId: 'work' }
          : {}
    )
    finish.resolve(true)
    expect((await cancelled).ok).toBe(true)
    expect((await move).outcome).toBe('interrupted-without-resume')
    expect(rig.starts).toHaveBeenCalledTimes(1)
    expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
  }
)

it.each(['deadline', 'revoked', 'selection', 'read', 'write'])(
  'keeps all cards together after %s',
  async (fault) => {
    const input = await (await busy())()
    const journal = rig.journal()
    const cancel = new AbortController()
    let current = true
    const late = fault === 'deadline' || fault === 'revoked'
    const move = rig.host.moveAccount({ ...input, signal: cancel.signal, current: () => current })
    await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
    await eventually(async () =>
      expect((await journal.reads.submission(input.operationId))?.handedOverAt).toBeDefined()
    )
    if (fault === 'read') {
      vi.spyOn(journal.queuedMessages, 'pauses').mockRejectedValueOnce(new Error('read'))
    } else if (fault === 'write') {
      const write = journal.write.bind(journal)
      vi.spyOn(journal, 'write').mockImplementation(async (op, prepare) => {
        if (op.kind === 'queue-resume') {
          throw new Error('write')
        }
        return write(op, prepare)
      })
    } else if (fault === 'selection') {
      current = false
    } else {
      if (fault === 'revoked') {
        cancel.abort()
      }
      expect((await move).outcome).toBe('interrupted-unconfirmed')
      expect((await journal.reads.submission(input.operationId))?.dispatchState).toBe('unknown')
    }
    await rig.settleAccepted(input.operationId, 'continued')
    const result = await move
    if (!late) {
      expect(result.outcome).toBe('continued')
    }
    await rig.host.queued.refresh.andDeliver(id)
    expect(rig.dispatch).toHaveBeenCalledTimes(2)
    expect((await journal.queuedMessages.pauses())[0]?.messageIds).toEqual(
      input.queue!.cards.map((c) => c.messageId)
    )
  },
  15000
)

it.each([false, true])(
  'allows another move after Stop during start before handover, later send %s',
  async (send) => {
    const snapshot = await busy(false)
    const input = await snapshot()
    const release = rig.holdNextStart()
    const move = rig.host.moveAccount(input)
    await eventually(() => expect(rig.starts).toHaveBeenCalledTimes(2))
    const cancelled = stop()
    await cancelled
    release()
    expect(await move).toMatchObject({ outcome: 'interrupted-without-resume', exitProven: true })
    expect(rig.dispatch).toHaveBeenCalledTimes(1)
    await eventually(() => expect(rig.host.startingSessionIds()).not.toContain(id))
    if (send) {
      const fence = rig.store.requireWritableRecord(id).lease.runtimeFence
      await rig.settleAccepted(await rig.workingSend({ fence }), 'later')
    }
    expect(rig.host.collaboratorsForTests().sessions.get(id)?.restartSelection).toBeUndefined()
    expect(await rig.host.moveAccount(await snapshot())).toEqual(
      send ? { outcome: 'assigned' } : { outcome: 'refused', reason: 'queue-paused' }
    )
  }
)

it.each([
  'generation',
  'input-count',
  'unsettled-submissions',
  'list',
  'pauses',
  'personStopDecides'
] as const)('distinguishes a pre-handover %s failure from an unanswered Continue', async (read) => {
  const input = await (await busy())()
  const host = rig.host
  const journal = rig.journal()
  const send = host.send
  vi.spyOn(host, 'send').mockImplementationOnce((...args) => {
    const error = new Error('read failed')
    if (read === 'input-count' || read === 'unsettled-submissions') {
      const queue = journal.queuedMessages
      const list = queue.list.bind(queue)
      vi.spyOn(queue, 'list').mockImplementationOnce(async () => {
        const cards = await list()
        const original = journal.reads.input.bind(journal.reads)
        const inputs = vi.spyOn(journal.reads, 'input')
        if (read === 'unsettled-submissions') {
          inputs.mockImplementationOnce(original)
        }
        inputs.mockRejectedValueOnce(error)
        return cards
      })
    } else if (read === 'generation') {
      vi.spyOn(journal.reads, read).mockRejectedValueOnce(error)
    } else if (read === 'personStopDecides') {
      vi.spyOn(journal.stopMarks, read).mockRejectedValueOnce(error)
    } else {
      vi.spyOn(journal.queuedMessages, read).mockRejectedValueOnce(error)
    }
    return send(...args)
  })
  expect(await host.moveAccount(input)).toMatchObject({
    outcome: 'interrupted-without-resume',
    exitProven: true
  })
  expect(rig.dispatch).toHaveBeenCalledTimes(1)
})

it.each(['once', 'repeatedly'])(
  'keeps mail behind personal cards when the second pause save fails %s',
  async (fault) => {
    const input = await (await busy())()
    const journal = rig.journal()
    const mark = journal.markQueueReopen.bind(journal)
    let attempts = 0
    vi.spyOn(journal, 'markQueueReopen').mockImplementation(async (...args) => {
      attempts++
      if (attempts === 2 || (attempts > 2 && fault === 'repeatedly')) {
        throw new Error('save failed')
      }
      return mark(...args)
    })
    const move = rig.host.moveAccount(input)
    await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
    await move
    await rig.settleAccepted(input.operationId, 'continued')
    await rig.host.queued.refresh.andDeliver(id)
    expect(rig.dispatch).toHaveBeenCalledTimes(2)
    expect((await journal.queuedMessages.pauses())[0]?.messageIds).toEqual(
      input.queue!.cards.map((c) => c.messageId)
    )
    if (fault === 'once') {
      expect(journal.reopenFloor()).toBeNull()
    }
  }
)

it('refuses a working move before stopping while update admission is closed', async () => {
  const input = await (await busy())()
  const admission = new TerminalUpdateAdmission()
  bindOrcadStopTerminalAdmission(admission)
  admission.close(60_000, 'update')
  try {
    expect(await rig.host.moveAccount(input)).toEqual({
      outcome: 'refused',
      reason: 'update-in-progress'
    })
  } finally {
    admission.close(0, 'update')
  }
  expect(rig.host.reads.agentRunning(id)).toBe(true)
  expect(rig.starts).toHaveBeenCalledTimes(1)
  expect(rig.dispatch).toHaveBeenCalledTimes(1)
  expect(await rig.journal().stopMarks.latest()).toBeNull()
})

it.each(['ordinary', 'continue'] as const)(
  'only blocks another move while the unanswered %s send still has an owner',
  async (source) => {
    const snapshot = source === 'ordinary' ? await setup() : await busy(false)
    const input = await snapshot()
    const cancel = new AbortController()
    const move =
      source === 'continue' ? rig.host.moveAccount({ ...input, signal: cancel.signal }) : undefined
    const messageId = move ? input.operationId : await rig.workingSend()
    if (move) {
      await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
      await eventually(async () =>
        expect((await rig.submission(messageId))?.handedOverAt).toBeDefined()
      )
      cancel.abort()
      expect((await move).outcome).toBe('interrupted-unconfirmed')
    }
    expect((await rig.host.moveAccount(await snapshot())).outcome).toBe('refused')
    const child = rig.host.collaboratorsForTests().sessions.get(id)!.child!
    await rig.host.handleAdapterEvent({
      type: 'ended',
      sessionId: id,
      fence: child.fence,
      acquisitionGeneration: child.generation!,
      cause: 'unexpected-exit',
      reason: 'exited'
    })
    for (const restart of [false, true]) {
      if (restart) {
        await rig.quitRestartHostProcess()
      }
      await eventually(async () =>
        expect(await rig.submission(messageId)).toMatchObject({
          dispatchState: 'unknown',
          recovered: true
        })
      )
      expect(await rig.host.moveAccount(await snapshot())).toEqual({ outcome: 'assigned' })
    }
    expect(rig.dispatch).toHaveBeenCalledTimes(move ? 2 : 1)
  }
)

it('hands Continue to a replacement once when its first child refused before writing', async () => {
  const input = await (await busy(false))()
  rig.dispatch.mockImplementationOnce(async () => {
    throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
  })
  const move = rig.host.moveAccount(input)
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(3))
  expect(rig.dispatch.mock.calls[2][0].clientMessageId).toBe(input.operationId)
  await rig.settleAccepted(input.operationId, 'continued')
  expect((await move).outcome).toBe('continued')
  expect(rig.dispatch).toHaveBeenCalledTimes(3)
})

it('continues once on the new account after switching a working chat from Claude to Codex', async () => {
  const snapshot = await setup({
    agent: 'claude',
    beforeAttach: (host, root) => {
      host.deps.resolveSwitchAccountHome = async () => ({
        variable: 'CODEX_HOME',
        path: join(root, 'a')
      })
    }
  })
  await rig.settleAccepted(await rig.workingSend(), 'first')
  await startCodexTurn(await rig.workingSend({ targetSelection: { agent: 'codex' } }))
  const input = await snapshot()
  expect(input.record.provider).toBe('codex')
  const move = rig.host.moveAccount(input)
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(3))
  expect(rig.dispatch.mock.calls[2][0].clientMessageId).toBe(input.operationId)
  expect(rig.store.requireWritableRecord(id).launchedAccount?.accountId).toBe('b')
  await rig.settleAccepted(input.operationId, 'continued')
  expect((await move).outcome).toBe('continued')
  expect(rig.dispatch).toHaveBeenCalledTimes(3)
})
