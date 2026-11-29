// `orchestration run --from <address>` reads every unread message at that address and marks it read. Run
// from a bot's Home Chat address, it never takes question re-check mail not proven live (re-checks off,
// as by default, after an enabled run left some), while its ordinary mail is read as before.
import { afterEach, expect, it, vi } from 'vitest'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../../shared/bots/bot-item-mail-sender'
import { botItemAskRecheckMailId } from '../../../../../../shared/bots/bot-item-ask-recheck-mail'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { RpcContext } from '../../../core'
import { ORCHESTRATION_GATE_METHODS } from './gates'

const HOME = 'orca_session_id:54889ba4-947c-4531-8221-8ab6aea262a9'
const dbs: OrchestrationDb[] = []
afterEach(() => dbs.splice(0).forEach((db) => db.close()))

it('leaves re-check mail unread when a run coordinates from that address, and reads ordinary mail', async () => {
  delete process.env.ORCA_BOT_ASK_RECHECK
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'Already finished' })
  db.updateTaskStatus(task.id, 'completed')
  const recheck = botItemAskRecheckMailId('item-uid', 41)
  db.insertMessage({
    id: recheck,
    from: BOT_ITEM_MAIL_SENDER,
    to: HOME,
    type: 'status',
    subject: 'Re-check your open question',
    body: 'wake',
    orcaAuthored: 'item-mail'
  })
  db.insertMessage({
    id: 'msg_report_1',
    from: 'dispatch:ctx_1',
    to: HOME,
    type: 'status',
    subject: 'Done',
    body: 'done'
  })
  const runtime = {
    getOrchestrationDb: () => db,
    botItems: { openedStore: () => null, chatRootOf: (id: string) => id },
    bots: { list: () => [] }
  }
  const run = ORCHESTRATION_GATE_METHODS.find((method) => method.name === 'orchestration.run')!
  await run.handler(
    { spec: 'Coordinate', from: HOME, pollIntervalMs: 1 },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run whose only task is done reads the mail database and the items store.
    { runtime } as unknown as RpcContext
  )
  // The loop runs in the background: one pass reads the mail, and the finished task ends it.
  await vi.waitFor(() => expect(db.getActiveCoordinatorRun()).toBeFalsy())

  expect(db.areUnreadMessages(HOME, ['msg_report_1'])).toBe(false)
  expect(db.areUnreadMessages(HOME, [recheck])).toBe(true)
})
