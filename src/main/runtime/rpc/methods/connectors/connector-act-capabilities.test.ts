import { expect, it } from 'vitest'
import { requireCloudCapabilities, requireStillPostable } from './connector-act-capabilities'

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
