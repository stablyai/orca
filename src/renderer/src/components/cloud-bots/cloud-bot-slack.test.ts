import { describe, expect, it } from 'vitest'
import { RouteView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { RouteId } from '../../../../shared/cloud-bots/cloud-bots-wire-primitives'
import {
  DEFAULT_SLACK_EVENT_POLICY,
  newCloudBotRouteId,
  slackRouteBody,
  slackRouteOf
} from './cloud-bot-slack'

const route = (patch: Record<string, unknown> = {}) =>
  RouteView.parse({
    routeId: 'cbo_0123456789abcdef01234567',
    source: 'slack',
    scope: { source: 'slack', teamId: 'T1', appId: 'A1', channelIds: ['C1', 'C2'] },
    eventPolicy: { mention: 'react', message: 'ignore' },
    conversationMode: 'single',
    state: 'enabled',
    createdAt: 1,
    updatedAt: 2,
    ...patch
  })

describe('slackRouteOf', () => {
  it('finds the route of that workspace', () => {
    expect(slackRouteOf([route()], 'T1')).toMatchObject({
      routeId: 'cbo_0123456789abcdef01234567',
      appId: 'A1',
      channelIds: ['C1', 'C2'],
      enabled: true,
      conversationMode: 'single'
    })
    expect(slackRouteOf([route()], 'T2')).toBeNull()
  })

  it('leaves a route of another source or shape alone', () => {
    expect(slackRouteOf([route({ source: 'linear' })], 'T1')).toBeNull()
    const malformed = route({
      scope: { source: 'slack', teamId: 'T1', appId: 'A1', channelIds: [1] }
    })
    expect(slackRouteOf([malformed], 'T1')).toBeNull()
  })
})

describe('slackRouteBody', () => {
  const scope = { teamId: 'T1', appId: 'A1', channelIds: ['C9'] }

  it('keeps an existing route’s events and mode when its channels change', () => {
    const body = slackRouteBody(slackRouteOf([route()], 'T1'), scope, 'req_route_1')
    expect(body).toEqual({
      v: 1,
      requestId: 'req_route_1',
      scope: { source: 'slack', teamId: 'T1', appId: 'A1', channelIds: ['C9'] },
      eventPolicy: { mention: 'react', message: 'ignore' },
      conversationMode: 'single',
      state: 'enabled'
    })
  })

  it('a new route reacts to mentions, in threads', () => {
    const body = slackRouteBody(null, scope, 'req_route_1', 'disabled')
    expect(body.eventPolicy).toEqual(DEFAULT_SLACK_EVENT_POLICY)
    expect(body.conversationMode).toBe('thread')
    expect(body.state).toBe('disabled')
  })
})

it('mints route ids the wire accepts', () => {
  const ids = new Set(Array.from({ length: 20 }, newCloudBotRouteId))
  expect(ids.size).toBe(20)
  for (const id of ids) {
    expect(RouteId.safeParse(id).success).toBe(true)
  }
})
