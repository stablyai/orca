import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageType } from '../../db/orchestration-records'
import { OrchestrationMailboxNotificationCoordinator } from '../notifications/mailbox-notification-coordinator'
import type {
  OrchestrationMailboxOwner,
  OrchestrationMailboxTerminal
} from '../routing/mailbox-owner'
import type { OrchestrationMailboxPointerDelivery } from './mailbox-pointer-delivery'
import {
  messageTypeHasOrchestrationWaiter,
  selectOrchestrationPointerBatch,
  selectOrchestrationPointerMessageIds,
  selectOrchestrationPointerSequence,
  shouldReleaseOrchestrationPointer,
  type OrchestrationMessageWaiter
} from './mailbox-pointer-eligibility'

const tempDirs: string[] = []
const openDbs: OrchestrationDb[] = []

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function setup(initialWaiters?: readonly OrchestrationMessageWaiter[]) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-passive-pointer-'))
  tempDirs.push(dir)
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  openDbs.push(db)

  const run = db.createRun({
    objective: 'Suppress passive mailbox pointers while waiting',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'tab-1:leaf-1'
  })
  const mailboxHandle = `run:${run.id}`
  const terminal: OrchestrationMailboxTerminal = {
    ptyId: 'pty-coord',
    handle: 'term_coord',
    paneKeys: ['tab-1:leaf-1'],
    lastAgentStatus: 'idle',
    lastAgentStatusObservedLive: true
  }

  let waiters: Set<OrchestrationMessageWaiter> | undefined = initialWaiters
    ? new Set(initialWaiters)
    : undefined
  const deliverForHandle = vi.fn()
  const resolveMessageWaiters = vi.fn()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements only the mailbox-owner methods exercised by hasDeliverableMail.
  const mailboxOwner = {
    resolveAll: () => [mailboxHandle],
    routeForeignDirectMessages: () => [],
    routeDetachedDirectMessages: () => ({ mailboxes: [], hasMore: false })
  } as unknown as OrchestrationMailboxOwner
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: coordinator delegates delivery through deps.deliverForHandle in these tests.
  const pointerDelivery = {
    deliver: vi.fn(),
    deliverForHandle: vi.fn(),
    retirePty: vi.fn()
  } as unknown as OrchestrationMailboxPointerDelivery<OrchestrationMessageWaiter>

  const coordinator = new OrchestrationMailboxNotificationCoordinator({
    mailboxOwner,
    pointerDelivery,
    getDb: () => db,
    getTerminalForHandle: () => terminal,
    getPaneKeyForHandle: () => 'tab-1:leaf-1',
    getMessageWaiters: () => waiters,
    hasTerminalHandle: () => true,
    deliverForHandle,
    notifyMessageArrived: vi.fn(),
    resolveMessageWaiters
  })

  const insert = (type: MessageType, subject: string) =>
    db.insertMessage({
      from: 'term_worker',
      to: mailboxHandle,
      subject,
      type,
      runId: run.id,
      deliveryContract: 'current_delivery'
    })

  return {
    db,
    mailboxHandle,
    terminal,
    coordinator,
    deliverForHandle,
    resolveMessageWaiters,
    insert,
    setWaiters: (next?: readonly OrchestrationMessageWaiter[]) => {
      waiters = next ? new Set(next) : undefined
    },
    getWaiters: () => waiters
  }
}

describe('passive mailbox pointer suppression while waiting (#16822)', () => {
  it('suppresses status and legacy unread heartbeat pointers while a filtered waiter is active', async () => {
    const ctx = setup([{ typeFilter: ['worker_done', 'escalation', 'question'] }])
    const heartbeat = ctx.insert('heartbeat', 'still working')
    const status = ctx.insert('status', 'checkpoint')
    // Simulate a pre-upgrade unread heartbeat row (origin/main marks new heartbeats handled on insert).
    ctx.db.db
      .prepare('UPDATE messages SET read = 0, delivered_at = NULL WHERE id = ?')
      .run(heartbeat.id)
    expect(ctx.db.areUnreadMessages(ctx.mailboxHandle, [status.id, heartbeat.id])).toBe(true)

    expect(
      selectOrchestrationPointerBatch({
        db: ctx.db,
        mailboxHandle: ctx.mailboxHandle,
        waiters: ctx.getWaiters(),
        reservedTypes: undefined
      }).messages
    ).toEqual([])
    expect(
      selectOrchestrationPointerSequence({
        db: ctx.db,
        mailboxHandle: ctx.mailboxHandle,
        waiters: ctx.getWaiters(),
        reservedTypes: undefined
      })
    ).toBeUndefined()
    expect(
      selectOrchestrationPointerMessageIds({
        db: ctx.db,
        mailboxHandle: ctx.mailboxHandle,
        waiters: ctx.getWaiters(),
        reservedTypes: undefined
      })
    ).toEqual([])

    expect(
      shouldReleaseOrchestrationPointer(ctx.db, ctx.mailboxHandle, [status], ctx.getWaiters())
    ).toBe(true)
    expect(
      shouldReleaseOrchestrationPointer(
        ctx.db,
        ctx.mailboxHandle,
        [status, heartbeat],
        ctx.getWaiters()
      )
    ).toBe(true)
    expect(ctx.coordinator.hasDeliverableMail(ctx.terminal)).toBe(false)

    ctx.coordinator.notifyMessageArrived(ctx.mailboxHandle, 'status')
    ctx.coordinator.notifyMessageArrived(ctx.mailboxHandle, 'heartbeat')
    await Promise.resolve()
    expect(ctx.deliverForHandle).not.toHaveBeenCalled()
    expect(ctx.resolveMessageWaiters).not.toHaveBeenCalled()
  })

  it('does not starve actionable mail or release mixed batches while a filtered waiter is active', async () => {
    const ctx = setup([{ typeFilter: ['worker_done'] }])
    const status = ctx.insert('status', 'progress')
    const escalation = ctx.insert('escalation', 'blocked')
    ctx.insert('worker_done', 'done')

    const batch = selectOrchestrationPointerBatch({
      db: ctx.db,
      mailboxHandle: ctx.mailboxHandle,
      waiters: ctx.getWaiters(),
      reservedTypes: undefined
    })
    expect(batch.messages.map((message) => message.id)).toEqual([escalation.id])

    expect(
      shouldReleaseOrchestrationPointer(
        ctx.db,
        ctx.mailboxHandle,
        [escalation, status],
        ctx.getWaiters()
      )
    ).toBe(false)

    ctx.coordinator.notifyMessageArrived(ctx.mailboxHandle, 'handoff')
    await Promise.resolve()
    expect(ctx.deliverForHandle).toHaveBeenCalledTimes(1)
    const reservedTypes = ctx.deliverForHandle.mock.calls[0]?.[1]
    expect(reservedTypes).toEqual(new Set(['heartbeat', 'status', 'worker_done']))
  })

  it('preserves status pointer delivery when no waiter is active', async () => {
    const ctx = setup()
    const status = ctx.insert('status', 'checkpoint')

    expect(
      selectOrchestrationPointerBatch({
        db: ctx.db,
        mailboxHandle: ctx.mailboxHandle,
        waiters: ctx.getWaiters(),
        reservedTypes: undefined
      }).messages.map((message) => message.id)
    ).toEqual([status.id])
    expect(
      shouldReleaseOrchestrationPointer(ctx.db, ctx.mailboxHandle, [status], ctx.getWaiters())
    ).toBe(false)

    ctx.coordinator.notifyMessageArrived(ctx.mailboxHandle, 'status')
    await Promise.resolve()
    expect(ctx.deliverForHandle).toHaveBeenCalledTimes(1)
    expect(ctx.deliverForHandle.mock.calls[0]?.[1]).toEqual(new Set())
  })

  it('still wakes a waiter that explicitly filters for status', async () => {
    const waiter: OrchestrationMessageWaiter = { typeFilter: ['status'] }
    const ctx = setup([waiter])
    ctx.insert('status', 'ready')

    expect(messageTypeHasOrchestrationWaiter(ctx.getWaiters(), 'status')).toBe(true)
    expect(messageTypeHasOrchestrationWaiter(ctx.getWaiters(), 'heartbeat')).toBe(false)

    ctx.coordinator.notifyMessageArrived(ctx.mailboxHandle, 'status')
    await Promise.resolve()
    expect(ctx.resolveMessageWaiters).toHaveBeenCalledTimes(1)
    expect(ctx.resolveMessageWaiters).toHaveBeenCalledWith([waiter])
    expect(ctx.deliverForHandle).not.toHaveBeenCalled()
  })
})
