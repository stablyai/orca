import { afterEach, expect, it, vi } from 'vitest'
import type { EnrichedAgentHookEventPayload } from '../../../../../agent-hooks/server/server-types'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { settledWriteStub } from '../../../../../providers/testing/settled-pty-write-stub'
import {
  createRuntime,
  LAUNCH_TOKEN,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  SECOND_TAB_ID,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from '../../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { classifyRuntimeLongPoll } from '../../../server/runtime-rpc-long-poll'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const harness = createOrchestrationRpcHarness()
const NOW = 1_800_000_000_000
const TURN = 'turn:initial'
const INCARNATION = `${PTY_ID}:mailbox-incarnation`

async function setup(options: { idle?: boolean; supportsStop?: boolean } = {}) {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  const { db, ctx } = harness.setup()
  let pane = PANE_KEY
  let turn = TURN
  let done = Boolean(options.idle)
  let listener: (paneKey: string) => void = () => {}
  let screenLines = ['› ']
  const readLocalWorkerTurn = vi.fn((currentPane: string): EnrichedAgentHookEventPayload | null =>
    currentPane === pane
      ? {
          paneKey: pane,
          connectionId: null,
          launchToken: LAUNCH_TOKEN,
          source: 'codex',
          receivedAt: done ? NOW + 1 : NOW,
          stateStartedAt: NOW,
          turnStartedAt: NOW - 1,
          ...(done ? { turnEndedAt: NOW + 1, turnEndDisposition: 'identified' as const } : {}),
          hostTurn: {
            owner: 'codex:session',
            currentTurnKey: turn,
            ...(done ? { completed: { turnKey: turn, endedAt: NOW + 1 } } : {})
          },
          payload: { agentType: 'codex', prompt: '', state: done ? 'done' : 'working' }
        }
      : null
  )
  const { runtime } = await createRuntime(db, {
    bindings: {
      readLocalWorkerTurn,
      subscribeAgentStatusRowChanges: (onChange) => {
        listener = onChange
        return () => {}
      }
    }
  })
  runtime.idleEvidenceSource.readCaughtUpRuledScreen = () => ({
    lines: screenLines,
    alternateScreen: false
  })
  const pointer = vi.fn((_ptyId: string, _data: string) => true)
  const stop = vi.fn((_agent: string, _key: string, _deadline: number) => true)
  runtime.setPtyController({
    write: pointer,
    writeWithSettlement: settledWriteStub(pointer),
    kill: () => false,
    bindGuardedWorkerStop: options.supportsStop === false ? undefined : () => stop
  })
  const task = db.createTask({ spec: 'First task' })
  const dispatch = createRootDispatch(
    db,
    task.id,
    TERMINAL_HANDLE,
    PANE_KEY,
    undefined,
    INCARNATION
  )
  const mailbox = `dispatch:${dispatch.id}`
  const params = {
    to: mailbox,
    from: 'term_coord',
    subject: 'Pivot',
    run: task.run_id,
    interrupt: true
  }
  runtime.onPtyData(PTY_ID, options.idle ? '\x1b]0;Codex\x07' : '\x1b]0;⠋ Codex\x07', 1)
  return {
    runtime,
    db,
    dispatch,
    mailbox,
    params,
    pointer,
    stop,
    readLocalWorkerTurn,
    send: (changes: Partial<typeof params> = {}, context = {}) =>
      harness.call(
        'orchestration.send',
        { ...params, ...changes },
        { ...ctx, runtime, ...context }
      ),
    setNewTurn: () => {
      turn = 'turn:replacement'
    },
    endTurn: () => {
      done = true
      screenLines = ['› ']
      listener(pane)
    },
    move: async () => {
      pane = `${SECOND_TAB_ID}:${LEAF_ID}`
      await runtime.syncWindowGraph(1, {
        tabs: [
          {
            tabId: SECOND_TAB_ID,
            worktreeId: WORKTREE_ID,
            title: 'Codex',
            activeLeafId: LEAF_ID,
            layout: null
          }
        ],
        leaves: [
          {
            tabId: SECOND_TAB_ID,
            worktreeId: WORKTREE_ID,
            leafId: LEAF_ID,
            paneRuntimeId: 1,
            ptyId: PTY_ID
          }
        ]
      })
      return pane
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
  harness.cleanup()
})

it('returns the stored row with no long-poll admission and stops after sender disconnect', async () => {
  const rig = await setup()
  const controller = new AbortController()
  expect(
    classifyRuntimeLongPoll({
      id: 'send',
      authToken: 'test',
      method: 'orchestration.send',
      params: rig.params
    })
  ).toBeNull()
  const receipt = await rig.send({}, { signal: controller.signal })
  expect(receipt).toMatchObject({ message: { subject: 'Pivot' } })
  expect(rig.db.getAllMessagesForHandle(rig.mailbox)).toHaveLength(1)
  expect(rig.stop).not.toHaveBeenCalled()
  controller.abort()
  await vi.advanceTimersByTimeAsync(1)
  expect(rig.stop).toHaveBeenCalledOnce()
  expect(rig.stop.mock.calls[0]?.slice(0, 2)).toEqual(['codex', '\x1b'])
})

it('retains committed mail when stop authority is revoked before the write', async () => {
  const rig = await setup()
  let revoked = false
  await rig.send(
    {},
    {
      revalidateLegacyCoordinator: () => {
        if (revoked) throw new Error('revoked')
        return rig.dispatch.run_id
      }
    }
  )
  revoked = true
  await vi.advanceTimersByTimeAsync(1)
  expect(rig.stop).not.toHaveBeenCalled()
  expect(rig.db.getAllMessagesForHandle(rig.mailbox)).toHaveLength(1)
})

it('reads the moved pane on hook-only end and keeps the Codex final-frame window', async () => {
  const rig = await setup()
  await rig.send()
  await vi.advanceTimersByTimeAsync(1)
  expect(rig.stop).toHaveBeenCalledOnce()
  const current = await rig.move()
  rig.readLocalWorkerTurn.mockClear()
  rig.endTurn()
  expect(rig.readLocalWorkerTurn).toHaveBeenCalledWith(current)
  expect(rig.pointer).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(750)
  expect(rig.readLocalWorkerTurn.mock.calls).toEqual([[current], [current]])
})

it('refuses an unsupported endpoint before delivery and skips foreground work for an idle worker', async () => {
  const unsupported = await setup({ supportsStop: false })
  await expect(unsupported.send()).rejects.toMatchObject({ code: 'unsupported_capability' })
  expect(unsupported.db.getAllMessagesForHandle(unsupported.mailbox)).toHaveLength(0)
  harness.cleanup()
  const idle = await setup({ idle: true })
  await idle.send()
  await vi.advanceTimersByTimeAsync(1)
  expect(idle.stop).not.toHaveBeenCalled()
  expect(idle.db.getAllMessagesForHandle(idle.mailbox)).toHaveLength(1)
})

it('leaves the next hook turn alone even if the PTY working status never changed', async () => {
  const rig = await setup()
  await rig.send()
  rig.setNewTurn()
  await vi.advanceTimersByTimeAsync(1)
  expect(rig.stop).not.toHaveBeenCalled()
  expect(rig.db.getAllMessagesForHandle(rig.mailbox)).toHaveLength(1)
})

it('keeps the resolved successor after its historical address goes away', async () => {
  const rig = await setup()
  const previous = createRootDispatch(
    rig.db,
    rig.db.createTask({ spec: 'Earlier task' }).id,
    'term_prior'
  )
  rig.db.db
    .prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?")
    .run(previous.id)
  rig.db.db
    .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
    .run(previous.id, rig.dispatch.id)
  await rig.send({ to: `dispatch:${previous.id}` })
  rig.db.db.prepare('DELETE FROM dispatch_contexts WHERE id = ?').run(previous.id)
  const history = vi.spyOn(rig.db, 'runsBoundToPane')
  await vi.advanceTimersByTimeAsync(1)
  expect(history).not.toHaveBeenCalled()
  expect(rig.stop).toHaveBeenCalledOnce()
  expect(rig.db.getAllMessagesForHandle(rig.mailbox)).toHaveLength(1)
})

it('keeps all 51 rows visible to explicit readers, with one stop for the turn', async () => {
  const rig = await setup()
  for (let index = 0; index < 51; index++) {
    await rig.send({ subject: `Mail ${index}` })
  }
  await vi.advanceTimersByTimeAsync(1)
  expect(rig.stop).toHaveBeenCalledOnce()
  expect(rig.pointer).not.toHaveBeenCalled()
  expect(rig.db.getAllMessagesForHandle(rig.mailbox).map((row) => row.subject)).toContain('Mail 50')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(rig.db.getAllMessagesForHandle(rig.mailbox)).toHaveLength(51)
})
