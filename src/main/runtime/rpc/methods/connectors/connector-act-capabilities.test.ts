import { expect, it, vi } from 'vitest'
import { connectorRefResolver } from '../../../../connector-cloud/connector-ref-resolution'
import { CONNECTOR_ACT_METHOD } from './connector-act'
import { requireCloudCapabilities, requireStillPostable } from './connector-act-capabilities'

vi.mock('../../../../bots/chats/bot-session-tabs', () => ({
  botOfSession: () => ({ id: 'bot-1', name: 'Kestrel' })
}))
vi.mock('../../../../bots/turns/bot-turn-for', () => ({ botTurnFor: async () => 'owner' }))

const OFF = new Set(['actions', 'actions.source'])
const ON = new Set([...OFF, 'teams'])
const COMPANY = '11111111-1111-4111-8111-111111111111'
const post = { verb: 'post' as const, args: { text: 'The pears are ripe.' } }

it.each([
  ['the command', { ...post, source: 'teams' as const, ref: '19:orchard@thread.tacv2' }],
  ['a ref alone', { ...post, ref: `teams:${COMPANY}:orchard` }]
])('sends nothing for Microsoft Teams by %s while it is off for the account', (_, request) => {
  const refused = expect.objectContaining({ code: 'connector_not_connected' })
  expect(() => requireCloudCapabilities(request, OFF)).toThrow(refused)
  // Switched off while the request was being made ready.
  expect(() => requireStillPostable(request, OFF)).toThrow(refused)
  expect(() => requireStillPostable(request, null)).toThrow(refused)
  requireCloudCapabilities(request, ON)
  requireStillPostable(request, ON)
  const slack = { ...post, source: 'slack' as const, ref: '#orchard' }
  requireCloudCapabilities(slack, OFF)
  requireStillPostable(slack, OFF)
})

it('does not repeat a request for Microsoft Teams once it is switched off, and any other still', async () => {
  let features = ON
  // Busy, and Teams is off when it says so.
  const call = vi.fn(async () => {
    features = OFF
    return { ok: false, status: 503, error: 'unavailable', retryAfterMs: 1 }
  })
  const cloud = { call, cloudFeatures: () => features, status: () => 'ready', isIdle: () => false }
  const bots = {
    lookAround: { botOfReplyOnly: () => null, botOfLook: () => null },
    getConnectorCloud: () => cloud,
    getExternalConversationSeam: () => null,
    records: { enabled: () => true }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CONNECTOR_ACT_METHOD reads only these runtime members.
  const context = { runtime: { parts: { bots } } } as unknown as Parameters<
    typeof CONNECTOR_ACT_METHOD.handler
  >[1]
  const act = (source: string, ref: string) =>
    Promise.resolve(
      CONNECTOR_ACT_METHOD.handler(
        CONNECTOR_ACT_METHOD.params.parse({ ...post, sessionId: 'session-1', source, ref }),
        context
      )
    ).catch(() => null)
  await act('teams', '19:orchard@thread.tacv2')
  expect(call).toHaveBeenCalledTimes(1)
  await act('slack', '#orchard')
  expect(call.mock.calls.length).toBeGreaterThan(2)

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver uses only call.
  const transport = cloud as unknown as Parameters<typeof connectorRefResolver>[0]
  const resolve = connectorRefResolver(transport, new AbortController().signal, true, () =>
    features.has('teams')
  )
  features = ON
  call.mockClear()
  await expect(resolve('bot-1', 'teams', 'place', '19:orchard@thread.tacv2')).rejects.toThrow()
  expect(call).toHaveBeenCalledTimes(1)
})
