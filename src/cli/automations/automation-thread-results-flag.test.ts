import { describe, expect, it } from 'vitest'
import { THREAD_REPLIES_UNSUPPORTED } from '../../shared/automation-event-triggers'
import { getBotTargetFlags } from './automation-bot-create'

// A host whose Orca Cloud can't bind an event's thread.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: findBot reads only bots.list
const client = {
  call: async () => ({
    result: {
      bots: [{ id: 'b1', name: 'Ranger', agent: 'claude' }],
      threadReplies: false,
      webhooks: false
    }
  })
} as never

describe('--results-to thread on a host that binds no event threads', () => {
  it("is left to the host for a wait with no events, which answers through the thread's chat", async () => {
    const flags = new Map<string, string | boolean>([
      ['bot', 'Ranger'],
      ['results-to', 'thread']
    ])
    const found = await getBotTargetFlags(flags, client, undefined, { dtstart: 1 }, { by: 2 })
    expect(found?.target.resultsTo).toBe('thread')
  })

  it('is still refused for an automation events start', async () => {
    const flags = new Map<string, string | boolean>([
      ['bot', 'Ranger'],
      ['results-to', 'thread'],
      ['runs-in', 'new']
    ])
    const on = [{ id: 'e1', source: 'slack', event: 'message' }] as const
    await expect(getBotTargetFlags(flags, client, [...on], { dtstart: 1 })).rejects.toThrow(
      THREAD_REPLIES_UNSUPPORTED
    )
  })
})
