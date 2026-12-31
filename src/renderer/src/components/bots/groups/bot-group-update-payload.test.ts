import { expect, it } from 'vitest'
import {
  BOT_RUNTIME_CAPABILITIES,
  BOTS_GROUP_ANNOUNCEMENT_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import { botGroupUpdatePayload } from './bot-group-update-payload'

const input = {
  group: { id: 'release', revision: 3 },
  name: ' Release ',
  botIds: ['scout'],
  announcement: '  Follow this.  ',
  hostTakesAnnouncement: true
}

it('advertises support for group announcements', () => {
  expect(BOT_RUNTIME_CAPABILITIES).toContain(BOTS_GROUP_ANNOUNCEMENT_RUNTIME_CAPABILITY)
})

it('sends a trimmed announcement when the host supports it', () => {
  expect(botGroupUpdatePayload(input)).toEqual({
    groupId: 'release',
    revision: 3,
    name: 'Release',
    botIds: ['scout'],
    announcement: 'Follow this.'
  })
})

it('clears an announcement with null when the host supports it', () => {
  expect(botGroupUpdatePayload({ ...input, announcement: '   ' })).toMatchObject({
    announcement: null
  })
})

it('omits the announcement key when the host lacks the capability', () => {
  const payload = botGroupUpdatePayload({ ...input, hostTakesAnnouncement: false })
  expect('announcement' in payload).toBe(false)
  expect(payload).toEqual({
    groupId: 'release',
    revision: 3,
    name: 'Release',
    botIds: ['scout']
  })
})
