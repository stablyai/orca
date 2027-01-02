import { expect, it } from 'vitest'
import {
  BOT_RUNTIME_CAPABILITIES,
  BOTS_GROUP_ANNOUNCEMENT_RUNTIME_CAPABILITY
} from '#shared/bot-runtime-capabilities'
import {
  botGroupAnnouncementHostMode,
  botGroupUpdatePayload,
  mergeBotGroupAnnouncement
} from './bot-group-update-payload'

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

it.each([
  ['an unverified host', false, false, 'checking'],
  ['an unverified host with a cached capability', false, true, 'checking'],
  ['a verified capable host', true, true, 'editable'],
  ['a verified incapable host', true, false, 'unsupported']
] as const)('classifies %s', (_name, verified, capable, expected) => {
  expect(botGroupAnnouncementHostMode(verified, capable)).toBe(expected)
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

it.each<[string, string, string | undefined, string | undefined, string]>([
  ['an untouched empty draft', '', undefined, 'New announcement', 'New announcement'],
  [
    'an untouched saved draft',
    ' Old announcement ',
    'Old announcement',
    'New announcement',
    'New announcement'
  ],
  ['a locally edited draft', 'My draft', 'Old announcement', 'New announcement', 'My draft']
])('refresh %s', (_name, current, previous, refreshed, expected) => {
  expect(mergeBotGroupAnnouncement(current, previous, refreshed)).toBe(expected)
})
