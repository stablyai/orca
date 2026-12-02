import { afterEach, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import {
  LEAF_ID,
  PTY_ID,
  SECOND_TAB_ID,
  TAB_ID,
  WORKTREE_ID
} from '../../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { movePaneFirst } from '../../../../terminal/layout/bind-first-pane.test-fixture'
import { cleanup, IDLE_TITLE, INCARNATION, setup } from './send-terminal-interrupt.test-fixture'

afterEach(cleanup)

it('admits the message only after the terminal has stopped its active turn', async () => {
  const { send, runtime, db, mailbox, interrupts } = await setup('working')
  const sending = send()
  await vi.waitFor(() => expect(interrupts()).toEqual(['\x03']))
  expect(db.getAllMessagesForHandle(mailbox)).toEqual([])

  runtime.onPtyData(PTY_ID, IDLE_TITLE, 2)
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
  const foreground = Promise.withResolvers<void>()
  const { send, db, mailbox, interrupts } = await setup('idle', foreground.promise)
  const sending = send()
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect(db.getAllMessagesForHandle(mailbox)).toHaveLength(1)
    expect(interrupts()).toEqual([])
  } finally {
    foreground.resolve()
  }
  await expect(sending).resolves.toMatchObject({ message: { subject: 'Pivot' } })
})

it('joins a foreground probe that outlasted the first send', async () => {
  const foreground = Promise.withResolvers<void>()
  const { send, inspectProcess, runtime, interrupts } = await setup('working', foreground.promise)
  const refused = expect(send()).rejects.toMatchObject({ code: 'terminal_interrupt_refused' })
  await vi.waitFor(() => expect(inspectProcess).toHaveBeenCalledTimes(1))
  await vi.advanceTimersByTimeAsync(2_000)
  await refused

  const sending = send()
  await vi.advanceTimersByTimeAsync(0)
  foreground.resolve()
  await vi.waitFor(() => expect(interrupts()).toEqual(['\x03']))
  expect(inspectProcess).toHaveBeenCalledTimes(1)
  runtime.onPtyData(PTY_ID, IDLE_TITLE, 2)
  await expect(sending).resolves.toMatchObject({ message: { subject: 'Pivot' } })
})

it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'keeps the stable leaf across a tab move during the probe',
  async () => {
    const foreground = Promise.withResolvers<void>()
    const { send, inspectProcess, runtime, interrupts } = await setup('working', foreground.promise)
    const sending = send()
    await vi.waitFor(() => expect(inspectProcess).toHaveBeenCalledTimes(1))
    movePaneFirst(runtime, TAB_ID, {
      worktreeId: WORKTREE_ID,
      tabId: SECOND_TAB_ID,
      leafId: LEAF_ID,
      ptyId: PTY_ID,
      incarnationId: INCARNATION
    })
    foreground.resolve()
    await vi.waitFor(() => expect(interrupts()).toEqual(['\x03']))
    runtime.onPtyData(PTY_ID, IDLE_TITLE, 2)
    await expect(sending).resolves.toMatchObject({ message: { subject: 'Pivot' } })
  }
)

it('keeps the resolved follow-up if its historical predecessor is removed during the wait', async () => {
  const { db, dispatch, send, runtime, interrupts, mailbox } = await setup('working')
  const previous = createRootDispatch(db, db.createTask({ spec: 'Earlier task' }).id, 'term_prior')
  db.db
    .prepare('UPDATE dispatch_contexts SET status = ? WHERE id = ?')
    .run('completed', previous.id)
  db.db
    .prepare('UPDATE dispatch_contexts SET follow_up_of_dispatch_id = ? WHERE id = ?')
    .run(previous.id, dispatch.id)

  const sending = send(undefined, `dispatch:${previous.id}`)
  await vi.waitFor(() => expect(interrupts()).toEqual(['\x03']))
  db.db.prepare('DELETE FROM dispatch_contexts WHERE id = ?').run(previous.id)
  runtime.onPtyData(PTY_ID, IDLE_TITLE, 2)
  await expect(sending).resolves.toMatchObject({ message: { subject: 'Pivot' } })
  expect(db.getAllMessagesForHandle(mailbox)).toHaveLength(1)
  expect(db.getAllMessagesForHandle(`dispatch:${previous.id}`)).toEqual([])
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
