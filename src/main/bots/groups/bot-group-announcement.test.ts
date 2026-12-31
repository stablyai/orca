import { expect, it, vi } from 'vitest'
import { BotGroupUpdate } from '#shared/bots/groups/bot-group'
import { BotGroupSchema } from '#shared/bots/groups/bot-group-schema'
import { BOT_GROUP_ANNOUNCEMENT_MAX_LENGTH } from '#shared/bots/groups/bot-group-announcement'
import { updateBotGroup } from './bot-group-membership'
import { room, setup } from './bot-group-recovery.test-fixture'

const updateBase = { groupId: 'release', revision: 1 }

it.each<[string, string, { announcement?: string | null }, string | undefined]>([
  ['preserves the announcement when absent', 'Keep this.', {}, 'Keep this.'],
  ['clears the announcement with null', 'Keep this.', { announcement: null }, undefined],
  ['trims the announcement', 'Keep this.', { announcement: '  Follow this.  ' }, 'Follow this.']
])('updateBotGroup %s', async (_name, initial, change, expected) => {
  const records = {
    assertEnabled: vi.fn(),
    list: vi.fn(() => [{ id: 'scout', name: 'Scout', hostId: 'local' }])
  }
  const { groups, store } = setup({ bots: { records } })
  store.put({ ...room(), announcement: initial })

  const saved = await updateBotGroup(groups, { ...updateBase, ...change })

  expect(saved.announcement).toBe(expected)
  expect(groups.store.get('release').announcement).toBe(expected)
  expect(records.assertEnabled).toHaveBeenCalledOnce()
  expect(records.list).toHaveBeenCalledOnce()
})

it('parses a group saved before announcements had a field', () => {
  const saved = room()
  expect('announcement' in saved).toBe(false)
  expect(BotGroupSchema.parse(saved)).toMatchObject({ id: 'release', name: 'Release' })
})

it('keeps an announcement at the record limit', () => {
  const announcement = 'x'.repeat(BOT_GROUP_ANNOUNCEMENT_MAX_LENGTH)
  expect(BotGroupSchema.parse({ ...room(), announcement }).announcement).toBe(announcement)
})

it.each<[string, unknown]>([
  ['an oversized announcement', 'x'.repeat(BOT_GROUP_ANNOUNCEMENT_MAX_LENGTH + 1)],
  ['a non-string announcement', 42]
])('drops %s without dropping its group', (_name, announcement) => {
  const parsed = BotGroupSchema.parse({ ...room(), announcement })
  expect(parsed).toMatchObject({ id: 'release', name: 'Release' })
  expect(parsed.announcement).toBeUndefined()
})

it.each<[string, string | null | undefined]>([
  ['absent', undefined],
  ['null', null],
  ['at the limit', 'x'.repeat(BOT_GROUP_ANNOUNCEMENT_MAX_LENGTH)]
])('BotGroupUpdate accepts an announcement that is %s', (_name, announcement) => {
  const parsed = BotGroupUpdate.parse({ ...updateBase, announcement })
  expect(parsed.announcement).toBe(announcement)
})

it.each<[string, unknown]>([
  ['above the limit', 'x'.repeat(BOT_GROUP_ANNOUNCEMENT_MAX_LENGTH + 1)],
  ['not a string', 42]
])('BotGroupUpdate rejects an announcement that is %s', (_name, announcement) => {
  expect(BotGroupUpdate.safeParse({ ...updateBase, announcement }).success).toBe(false)
})
