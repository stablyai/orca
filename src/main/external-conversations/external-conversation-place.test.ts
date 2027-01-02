import { expect, it, vi } from 'vitest'
import type { ConnectorRefResolver } from '../connector-cloud/connector-ref-resolution'
import { createRuntimePlaceNamer, nameConversationPlace } from './external-conversation-place'

const CHANNEL = '19:orchard@thread.tacv2'
const key = { source: 'teams' as const, externalId: 'thread-1' }

it('names a channel in Microsoft Teams, asked once while Teams is on, and no chat there', async () => {
  const resolve = vi.fn<ConnectorRefResolver>(async () => ({
    ref: 'teams:company:channel',
    label: 'Harbor walk'
  }))
  let features = new Set(['refs', 'actions'])
  const cloud = { refResolver: () => resolve, cloudFeatures: () => features }
  const namer = createRuntimePlaceNamer({ parts: { bots: { getConnectorCloud: () => cloud } } })
  const named = (kind: 'channel' | 'private_channel' | 'group_message' | 'direct_message') =>
    nameConversationPlace(key, { kind, id: CHANNEL }, 'scout', namer)

  expect(await named('channel')).toBeNull()
  features = new Set([...features, 'teams'])
  expect(await named('group_message')).toBeNull()
  expect(await named('direct_message')).toBeNull()
  expect(resolve).not.toHaveBeenCalled()
  expect(await named('channel')).toBe('Harbor walk')
  expect(await named('channel')).toBe('Harbor walk')
  expect(resolve.mock.calls).toEqual([['scout', 'teams', 'place', CHANNEL]])
})
