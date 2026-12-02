import { afterEach, expect, it, vi } from 'vitest'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import {
  createRuntime,
  PANE_KEY,
  PTY_ID,
  SECOND_PANE_KEY,
  TERMINAL_HANDLE
} from '../../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const harness = createOrchestrationRpcHarness()
const INCARNATION = 'mailbox-incarnation'
const WORKING_TITLE = '\x1b]0;⠋ Claude Code\x07'
const IDLE_TITLE = '\x1b]0;✳ Claude Code\x07'

afterEach(() => {
  vi.useRealTimers()
  harness.cleanup()
})

async function setup(mode: 'working' | 'idle' | 'foreign pane' | 'foreign program') {
  const { db } = harness.setup()
  const { runtime, write } = await createRuntime(db, { launchAgent: 'claude' })
  const foreground = mode === 'foreign program' ? 'fzf' : 'claude'
  runtime.setPtyController({
    write,
    kill: () => false,
    getForegroundProcess: async () => foreground,
    supportsForegroundObservation: () => true,
    inspectProcess: async () => ({
      foregroundProcess: foreground,
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId: PTY_ID,
        ptyIncarnationId: INCARNATION,
        authorityGeneration: 'test',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed',
        source: 'pty-master',
        foregroundKind: 'non-shell',
        processName: foreground
      }
    })
  })
  const task = db.createTask({ spec: 'Do the first task' })
  const dispatch = createRootDispatch(
    db,
    task.id,
    TERMINAL_HANDLE,
    mode === 'foreign pane' ? SECOND_PANE_KEY : PANE_KEY,
    undefined,
    `${PTY_ID}:${INCARNATION}`
  )
  vi.useFakeTimers()
  runtime.onPtyData(PTY_ID, mode === 'idle' ? IDLE_TITLE : WORKING_TITLE, 1)
  const mailbox = `dispatch:${dispatch.id}`
  return {
    db,
    runtime,
    mailbox,
    interrupts: () =>
      write.mock.calls.map((args: unknown[]) => args[1]).filter((data) => data === '\x03'),
    send: () =>
      harness.call(
        'orchestration.send',
        { from: 'term_coord', to: mailbox, run: task.run_id, subject: 'Pivot', interrupt: true },
        { runtime }
      )
  }
}

it('admits the message only after the terminal has stopped its active turn', async () => {
  const { send, runtime, db, mailbox, interrupts } = await setup('working')
  const sending = send()
  await vi.waitFor(() => expect(interrupts()).toEqual(['\x03']))
  expect(db.getAllMessagesForHandle(mailbox)).toEqual([])

  runtime.onPtyData(PTY_ID, IDLE_TITLE, 2)
  await vi.advanceTimersByTimeAsync(2_000)
  await expect(sending).resolves.toMatchObject({ message: { subject: 'Pivot' } })
  expect(db.getAllMessagesForHandle(mailbox)).toHaveLength(1)
})

it('sends ordinary mail with a warning when the stop is unconfirmed', async () => {
  const { send, db, mailbox, interrupts } = await setup('working')
  const sending = send()
  await vi.waitFor(() => expect(interrupts()).toEqual(['\x03']))
  await vi.advanceTimersByTimeAsync(9_000)
  expect(db.getAllMessagesForHandle(mailbox)).toEqual([])

  await vi.advanceTimersByTimeAsync(2_000)
  await expect(sending).resolves.toMatchObject({
    message: { subject: 'Pivot' },
    warnings: expect.arrayContaining([
      { code: 'interrupt_not_confirmed', message: 'Interrupt not confirmed; sent as normal mail.', recipient: mailbox }
    ])
  })
})

it.each(['foreign pane', 'foreign program'] as const)(
  'refuses a %s before sending either input or mail',
  async (mode) => {
    const { send, db, mailbox, interrupts } = await setup(mode)
    await expect(send()).rejects.toMatchObject({
      code: 'terminal_interrupt_refused',
      data: { effectsApplied: false }
    })
    expect(interrupts()).toEqual([])
    expect(db.getAllMessagesForHandle(mailbox)).toEqual([])
  }
)

it('sends ordinary mail to an idle worker without writing an interrupt', async () => {
  const { send, db, mailbox, interrupts } = await setup('idle')
  await expect(send()).resolves.toMatchObject({ message: { subject: 'Pivot' } })
  expect(interrupts()).toEqual([])
  expect(db.getAllMessagesForHandle(mailbox)).toHaveLength(1)
})
