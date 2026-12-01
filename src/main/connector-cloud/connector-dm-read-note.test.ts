import { describe, expect, it } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { connectorAskerPrompt } from '../../shared/connector-asker-prompt'
import { dispatchDelivery } from './connector-deliveries'
import { fakeMachine, fakeSeam } from './fake-connector-seam.test-fixture'

const PLACE_ID = Buffer.from(JSON.stringify(['bot', 'bot1'])).toString('base64url')
// Text that names another DM, so a ref read from it would show.
const TEXT = 'implement, see slack:T9:D9'

function asker(externalId: string): ConnectorAsker {
  const [team, channel, thread] = externalId.split(':')
  return {
    userId: 'U1',
    role: 'member',
    place: { kind: channel!.startsWith('D') ? 'direct_message' : 'public_channel', id: channel! },
    text: TEXT,
    context: [],
    messageRef: `slack:${team}:${channel}:${thread}:1800000000.000200`
  }
}

// The prompt the chat would get: the delivery through dispatchDelivery, then the prompt as chat-send builds it.
async function promptFor(kind: 'start' | 'send', externalId: string): Promise<string> {
  const fake = fakeSeam()
  const conversation = { source: 'slack' as const, externalId }
  const shared = { deliveryId: 'd1', expiresAt: 1_900_000_000_000, conversation }
  const raw =
    kind === 'start'
      ? {
          ...shared,
          kind,
          agent: 'claude',
          placeId: PLACE_ID,
          prompt: TEXT,
          asker: asker(externalId)
        }
      : { ...shared, kind, text: TEXT, asker: asker(externalId) }
  const machine = fakeMachine(() => null)
  const dispatched = dispatchDelivery(
    fake.seam,
    machine.conversationHost(),
    { runTrigger: async () => true },
    raw,
    () => 60_000
  )
  await dispatched?.done
  const call = kind === 'start' ? fake.calls.start.mock.calls[0] : fake.calls.send.mock.calls[0]
  const input = call?.[3] as unknown as { asker: ConnectorAsker; note?: string }
  return connectorAskerPrompt('slack', input.asker, input.note)
}

const readRefs = (prompt: string) =>
  [...prompt.matchAll(/orca slack read (\S+)( --before)?/g)].map((read) => read[0])

describe('a Slack DM delivery', () => {
  it.each(['start', 'send'] as const)(
    'at the top level, a %s names the DM from its key to read',
    async (kind) => {
      const prompt = await promptFor(kind, 'T1:D1:D1:U0BOT')
      expect(readRefs(prompt)).toEqual(['orca slack read slack:T1:D1'])
    }
  )

  it.each([
    ['a DM thread', 'T1:D1:1800000000.000100:U0BOT'],
    ['a channel thread', 'T1:C1:1800000000.000100:U0BOT']
  ])('in %s, gets no DM read', async (_name, externalId) => {
    for (const kind of ['start', 'send'] as const) {
      const refs = readRefs(await promptFor(kind, externalId))
      expect(refs).not.toContain('orca slack read slack:T1:D1')
      expect(refs).not.toContain('orca slack read slack:T9:D9')
    }
  })
})
