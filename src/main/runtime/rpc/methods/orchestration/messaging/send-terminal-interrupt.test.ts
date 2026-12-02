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

async function setup(
  mode: 'working' | 'idle' | 'foreign pane' | 'foreign program',
  foregroundGate?: Promise<void>
) {
  const { db } = harness.setup()
  const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
  const write = vi.fn((_ptyId: string, _data: string) => true)
  const foreground = mode === 'foreign program' ? 'fzf' : 'claude'
  const inspectProcess = vi.fn(async () => {
    await foregroundGate
    return {
      foregroundProcess: foreground,
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId: PTY_ID,
        ptyIncarnationId: INCARNATION,
        authorityGeneration: 'test',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed' as const,
        source: 'pty-master' as const,
        foregroundKind: 'non-shell' as const,
        processName: foreground
      }
    }
  })
  runtime.setPtyController({
    write,
    kill: () => false,
    getForegroundProcess: async () => foreground,
    supportsForegroundObservation: () => true,
    inspectProcess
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
    inspectProcess,
    runtime,
    mailbox,
    interrupts: () =>
      write.mock.calls.map(([, data]) => data).filter((data) => data === '\x03'),
    send: (signal?: AbortSignal) =>
      harness.call(
        'orchestration.send',
        { from: 'term_coord', to: mailbox, run: task.run_id, subject: 'Pivot', interrupt: true },
        { runtime, signal }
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
      {
        code: 'interrupt_not_confirmed',
        message: 'Interrupt not confirmed; sent as normal mail.',
        recipient: mailbox
      }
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

it('refuses if the foreground check outlasts the addressed turn', async () => {
  const foreground = Promise.withResolvers<void>()
  const { send, inspectProcess, runtime, db, mailbox, interrupts } = await setup(
    'working',
    foreground.promise
  )
  const refused = expect(send()).rejects.toMatchObject({ code: 'terminal_interrupt_refused' })
  await vi.waitFor(() => expect(inspectProcess).toHaveBeenCalledTimes(1))

  runtime.onPtyData(PTY_ID, '\x1b]9999;{"state":"done"}\x07', 2)
  runtime.onPtyData(PTY_ID, '\x1b]9999;{"state":"working"}\x07', 3)
  foreground.resolve()
  await refused
  expect(interrupts()).toEqual([])
  expect(db.getAllMessagesForHandle(mailbox)).toEqual([])
})

it('keeps a shared interrupt when only one of its senders cancels', async () => {
  const foreground = Promise.withResolvers<void>()
  const { send, inspectProcess, runtime, db, mailbox, interrupts } = await setup(
    'working',
    foreground.promise
  )
  const sender = new AbortController()
  const cancelled = expect(send(sender.signal)).rejects.toMatchObject({ code: 'request_aborted' })
  await vi.waitFor(() => expect(inspectProcess).toHaveBeenCalledTimes(1))
  const sending = send()
  await vi.advanceTimersByTimeAsync(0)
  sender.abort()
  foreground.resolve()
  await vi.waitFor(() => expect(interrupts()).toEqual(['\x03']))
  runtime.onPtyData(PTY_ID, IDLE_TITLE, 2)
  await vi.advanceTimersByTimeAsync(2_000)
  await cancelled
  await expect(sending).resolves.toMatchObject({ message: { subject: 'Pivot' } })
  expect(db.getAllMessagesForHandle(mailbox)).toHaveLength(1)
})
