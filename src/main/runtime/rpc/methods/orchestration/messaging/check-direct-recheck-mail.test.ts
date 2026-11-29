// A direct unread read (`orca orchestration check`) never hands over question re-check mail that is not
// proven live: with re-checks off (the default) it is left out, while ordinary mail and history stay.
import { afterEach, expect, it } from 'vitest'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../../shared/bots/bot-item-mail-sender'
import { botItemAskRecheckMailId } from '../../../../../../shared/bots/bot-item-ask-recheck-mail'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { CheckMailReconciliation } from './check-mail-reconciliation'
import { checkDirectMailbox } from './check-direct'

const HOME = 'orca_session_id:54889ba4-947c-4531-8221-8ab6aea262a9'
const dbs: OrchestrationDb[] = []
afterEach(() => dbs.splice(0).forEach((db) => db.close()))

it('leaves re-check mail out of an unread read, and keeps it in history', async () => {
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a read uses the items store and the bot list.
  const runtime = {
    botItems: { openedStore: () => null, chatRootOf: (id: string) => id },
    bots: { list: () => [] }
  } as unknown as OrcaRuntimeService
  // The chat reads its own mail, as its environment names it.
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
  const read = (params: { peek?: boolean; all?: boolean }) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a direct read answers with its messages.
    checkDirectMailbox({
      params,
      runtime,
      db,
      handle: HOME,
      typeFilter: undefined,
      signal: undefined,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a peek takes nothing.
      reconciliation: {} as unknown as CheckMailReconciliation,
      reader,
      revalidateConsumer: () => {}
    }) as Promise<{ messages: { id: string }[] }>
  expect((await read({ peek: true })).messages.map((message) => message.id)).toEqual([
    'msg_report_1'
  ])
  const history = (await read({ all: true })).messages.map((message) => message.id)
  expect(history).toEqual(expect.arrayContaining([recheck, 'msg_report_1']))
})
