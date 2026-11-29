// A Run coordinator's check also takes its own unbound direct mail; it never takes question re-check
// mail not proven live (re-checks off, as by default, after an enabled run left some), while ordinary
// unbound mail is taken and the re-check mail stays unread for history.
import { afterEach, expect, it } from 'vitest'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../../shared/bots/bot-item-mail-sender'
import { botItemAskRecheckMailId } from '../../../../../../shared/bots/bot-item-ask-recheck-mail'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { CheckMailReconciliation } from './check-mail-reconciliation'
import { withOwnDirectMail } from './check-own-direct-mail'

const HOME = 'orca_session_id:54889ba4-947c-4531-8221-8ab6aea262a9'
const dbs: OrchestrationDb[] = []
afterEach(() => dbs.splice(0).forEach((db) => db.close()))

it("leaves re-check mail out of a Run coordinator's own-mail take, and takes ordinary mail", async () => {
  delete process.env.ORCA_BOT_ASK_RECHECK
  const db = new OrchestrationDb(':memory:')
  dbs.push(db)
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a take uses the items store and the bot list.
  const runtime = {
    botItems: { openedStore: () => null, chatRootOf: (id: string) => id },
    bots: { list: () => [] }
  } as unknown as OrcaRuntimeService
  const id = HOME.slice('orca_session_id:'.length)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields a reply hint reads.
  const reader = {
    address: HOME,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: id,
    sessionId: id,
    workspaceId: 'w'
  } as OrchestrationSessionCaller
  const taken: string[] = []
  const reconciliation = {
    takeDirect: (input: { selected: MessageRow[]; respond: (taken: MessageRow[]) => unknown }) => {
      taken.push(...input.selected.map((message) => message.id))
      db.markAsRead(
        input.selected.map((message) => message.id),
        { kind: 'orca' }
      )
      return input.respond(input.selected)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a check's answer carries its messages.
  const answer = (await withOwnDirectMail({
    runtime,
    db,
    reader,
    handle: HOME,
    runId: 'run_1',
    typeFilter: undefined,
    format: false,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a take calls only takeDirect.
    reconciliation: reconciliation as unknown as CheckMailReconciliation,
    revalidate: () => {},
    record: undefined,
    result: { messages: [], count: 0 }
  })) as { messages: { id: string }[] }

  expect(taken).toEqual(['msg_report_1'])
  expect(answer.messages.map((message) => message.id)).toEqual(['msg_report_1'])
  expect(db.areUnreadMessages(HOME, [recheck])).toBe(true)
  expect(db.areUnreadMessages(HOME, ['msg_report_1'])).toBe(false)
})
