import { rmSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import {
  WRITE_ACCEPTED,
  type WriteSettlement
} from '../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { OrchestrationMailboxOwner } from '../../runtime/orchestration/mailbox/routing/mailbox-owner'
import { writeOrchestrationPointerWithSettlement } from '../../runtime/orchestration/mailbox/terminal-pointer/mailbox-pointer-pty-write'
import { OrchestrationMailboxPointerState } from '../../runtime/orchestration/mailbox/terminal-pointer/mailbox-pointer-state'
import { submitOrchestrationMailboxPointer } from '../../runtime/orchestration/mailbox/terminal-pointer/mailbox-pointer-submit'
import {
  createDatabase,
  temporaryDirectories
} from '../../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { ptyIncarnationById } from './provider/ownership-state'
import { attach, cleanup, id } from './lazy-pty-test-harness'

afterEach(() => {
  cleanup()
  for (const dir of temporaryDirectories.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each(['dialog', 'typing', 'draft', 'replacement'])(
  'leaves Enter unattempted when %s changes in the queue',
  async (change) => {
    const { controller, provider, main, ipc } = await attach()
    await ipc.invokeFrom(main.webContents, 'pty:getTerminalAttention', [id])
    const db = createDatabase('queued-mail-')
    const prior = Promise.withResolvers<WriteSettlement>()
    const queued = Promise.withResolvers<void>()
    const sent: string[] = []
    provider.writeWithSettlement = (_, data) => {
      if (data === 'prior') {
        return prior.promise
      }
      sent.push(data)
      return WRITE_ACCEPTED
    }
    try {
      ptyIncarnationById.set(id, 'A')
      const blocker = controller.writeWithSettlement!(id, 'prior', 'orchestration')
      const handle = 'term_recipient'
      const target = { ptyId: id, processIncarnation: 'A' }
      const terminal = {
        ptyId: id,
        handle,
        paneKeys: [],
        lastAgentStatus: 'idle' as const,
        lastAgentStatusObservedLive: true
      }
      const expectedTarget = { terminal, processIncarnation: 'A' }
      const message = db.insertMessage({
        from: 'term_sender',
        to: handle,
        subject: 'notice',
        type: 'status',
        deliveryContract: 'current_delivery'
      })
      db.stageMailboxPointerEnter([message.id], target)
      db.markMailboxPointerWriteAttempted([message.id], target)
      const state = new OrchestrationMailboxPointerState()
      const flight = state.beginFlight(id)
      flight.typedInputRevisionAtWrite = 0
      let changed = false
      const getDb = () => db
      const mailboxOwner = new OrchestrationMailboxOwner({
        getDb,
        getTerminal: () => terminal,
        getTerminalProcessIncarnation: () => 'A',
        onRoutedMessageTypes() {},
        onForeignMailboxRouted() {}
      })
      submitOrchestrationMailboxPointer(
        {
          mailboxOwner,
          state,
          getDb,
          resolveSubmitTarget: () =>
            changed && change === 'replacement'
              ? { terminal, processIncarnation: 'B' }
              : expectedTarget,
          isLeafPtyProvenAbsent: async () => false,
          isPtyAwaitingUserInput: () => changed && change === 'dialog',
          readTypedInputRevision: () => (changed && change === 'typing' ? 1 : 0),
          verifyDeferredPointerInComposer: () => (changed ? 'unreadable' : 'matched'),
          writePty(ptyId, data, canDispatch) {
            const result = writeOrchestrationPointerWithSettlement({
              controller,
              ptyId,
              data,
              canDispatch
            })
            queued.resolve()
            return result
          },
          armSubmitCheck: () => null,
          settle() {},
          redrive() {},
          reportHeldNotice() {}
        },
        {
          mailboxHandle: handle,
          messages: [message],
          newestSequence: message.sequence,
          pointer: 'check mail',
          ptyId: id,
          flight,
          expectedTarget,
          resumedFromDeferral: change === 'draft'
        }
      )
      await queued.promise
      changed = true
      if (change === 'replacement') {
        ptyIncarnationById.set(id, 'B')
      }
      prior.resolve(WRITE_ACCEPTED)
      await blocker
      await new Promise((resolve) => setImmediate(resolve))
      expect(sent).toEqual([])
      expect(state.isDeferred(id)).toBe(change !== 'replacement')
      expect(db.getMessageById(message.id)).toMatchObject({
        delivered_at: null,
        pointer_enter_pending: change === 'replacement' ? 0 : 2
      })
    } finally {
      prior.resolve(WRITE_ACCEPTED)
      db.close()
    }
  }
)
