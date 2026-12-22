import { expect, it } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_ITEM_HANDLERS } from './bot-items'

/** Runs the command against a host that answers with the params it was sent. */
function snoozeUntil(flag: string): Promise<void> {
  const call = async (_method: string, params: unknown) => {
    throw new Error(JSON.stringify(params))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls the client.
  const client = { call } as unknown as HandlerContext['client']
  const flags = new Map<string, string | boolean>([
    ['id', '7'],
    ['until', flag]
  ])
  return BOT_ITEM_HANDLERS['bot item snooze']!({ client, flags, cwd: '/', json: false })
}

it('sends the instant an offset names', async () => {
  await expect(snoozeUntil('2027-01-04T09:00:00-05:00')).rejects.toThrow('"until":1799071200000')
})

it.each(['2027-01-04', '2027-01-04T09:00:00', '2027-02-30T09:00:00Z'])(
  'refuses %s, which names no one instant',
  async (flag) => {
    await expect(snoozeUntil(flag)).rejects.toThrow(/2027-01-04T09:00:00-05:00/)
  }
)
