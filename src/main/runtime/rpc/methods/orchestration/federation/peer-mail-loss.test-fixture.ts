import { expect, vi } from 'vitest'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'

export async function assertPeerMailLoss(input: {
  asker: OrchestrationDb
  server: OrchestrationDb
  recipientPane: string
  send: (params: Record<string, unknown>) => Promise<unknown>
  loseResponse: (lose: boolean) => void
}): Promise<void> {
  const { asker, server, recipientPane, send, loseResponse } = input
  const out = () => [
    ...asker.db.prepare('SELECT message_id FROM peer_questions_out WHERE awaiting = 1').all(),
    ...asker.db.prepare('SELECT message_id FROM peer_handoffs_out').all()
  ]
  const route = { from: 'term_a', on: 'devB', to: 'term_b' }
  loseResponse(true)
  for (const type of ['question', 'handoff']) {
    const sent = await send({ ...route, subject: `Lost answer ${type}`, type })
    expect(sent).toMatchObject({ ok: false })
  }
  expect(server.getInbox(10)).toHaveLength(2)
  expect(out()).toHaveLength(2)

  loseResponse(false)
  vi.spyOn(server, 'findActiveRemoteAttachmentForPane').mockImplementation((paneKey) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    paneKey === recipientPane ? ({ dispatch_id: 'ctx_remote', state: 'ready' } as never) : undefined
  )
  const refused = await send({ ...route, subject: 'Refused question', type: 'question' })
  expect(refused).toMatchObject({ ok: false, error: { code: 'capability_unsupported' } })
  expect(server.getInbox(10)).toHaveLength(2)
  expect(out()).toHaveLength(2)
}
