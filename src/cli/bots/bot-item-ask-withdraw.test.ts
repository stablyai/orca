// An Orca host from before withdraw answers `bots.items.withdrawAsk` with method_not_found; the
// command says to update that host instead of passing the raw RPC error on.
import { expect, it } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_ITEM_HANDLERS } from './bot-items'

function withdrawOn(call: HandlerContext['client']['call']): Promise<void> {
  const flags = new Map<string, string | boolean>([
    ['id', '7'],
    ['ask', 'e41'],
    ['reason', 'Antigravity is signed in again.']
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls the client.
  const client = { call } as unknown as HandlerContext['client']
  return BOT_ITEM_HANDLERS['bot item ask withdraw']!({ client, flags, cwd: '/', json: false })
}

it('tells an older host to update when it has no withdraw', async () => {
  const older = async () => {
    throw new RuntimeClientError('method_not_found', 'Unknown method: bots.items.withdrawAsk')
  }
  await expect(withdrawOn(older)).rejects.toMatchObject({
    code: 'incompatible_runtime',
    message: expect.stringMatching(/can't withdraw questions yet.*Update Orca/)
  })
})

it('passes any other refusal on as it came', async () => {
  const closed = async () => {
    throw new RuntimeClientError('question_closed', 'Item 7 question e41 is no longer open.')
  }
  await expect(withdrawOn(closed)).rejects.toMatchObject({ code: 'question_closed' })
})
