import { expect, it } from 'vitest'
import { dmKey, type Binding } from './feishu-binding'
import type { FeishuMessage } from './feishu-message'
import {
  feishuDmAllowed,
  feishuDmRefusal,
  readFeishuDmAllowlist,
  readFeishuGroupPolicy
} from './feishu-policy'

const binding: Binding = {
  account: 'account',
  bot: 'bot',
  profile: null,
  app: 'cli_example',
  owner: 'ou_owner',
  chat: 'oc_owner',
  pairedAt: 1,
  dmAllowlist: ['ou_friend'],
  group: { chatIds: ['oc_group'], senders: ['ou_member'] }
}
const dm = (sender_id: string, chat_id = 'oc_private'): FeishuMessage => ({
  chat_type: 'p2p',
  message_type: 'text',
  create_time: '1800000000000',
  event_id: 'event',
  message_id: 'om_message',
  chat_id,
  sender_id,
  content: 'Hello'
})

it('reads the current group policy shape and treats a missing sender list as no trusted senders', () => {
  expect(
    readFeishuGroupPolicy(
      JSON.stringify({ chatIds: ['oc_a', 'oc_b', 'oc_a'], senders: ['ou_one', 'ou_one'] })
    )
  ).toEqual({ chatIds: ['oc_a', 'oc_b'], senders: ['ou_one'] })
  expect(readFeishuGroupPolicy({ chatIds: ['oc_a'], senders: [] })).toEqual({
    chatIds: ['oc_a'],
    senders: []
  })
  expect(readFeishuGroupPolicy({ chatIds: ['oc_a'] })).toEqual({
    chatIds: ['oc_a'],
    senders: []
  })
})

it('converts the legacy single-group policy, including an empty member list', () => {
  expect(
    readFeishuGroupPolicy(JSON.stringify({ chatId: 'oc_group', members: ['ou_member', 'ou_two'] }))
  ).toEqual({ chatIds: ['oc_group'], senders: ['ou_member', 'ou_two'] })
  expect(readFeishuGroupPolicy({ chatId: 'oc_group', members: [] })).toEqual({
    chatIds: ['oc_group'],
    senders: []
  })
})

it('fails closed on missing or malformed policy data', () => {
  expect(readFeishuGroupPolicy(undefined)).toBeUndefined()
  expect(readFeishuGroupPolicy('{')).toBeUndefined()
  expect(
    readFeishuGroupPolicy(JSON.stringify({ chatIds: [], senders: ['ou_member'] }))
  ).toBeUndefined()
  expect(
    readFeishuGroupPolicy(JSON.stringify({ chatIds: ['oc_a'], senders: ['bad'] }))
  ).toBeUndefined()
  expect(readFeishuDmAllowlist(undefined)).toEqual([])
  expect(readFeishuDmAllowlist(JSON.stringify(['ou_one', 'ou_one']))).toEqual(['ou_one'])
  expect(readFeishuDmAllowlist(JSON.stringify(['bad']))).toEqual([])
})

it('admits the paired owner in the paired DM and allowlisted members anywhere', () => {
  expect(feishuDmAllowed(binding, dm('ou_owner', 'oc_owner'))).toBe(true)
  expect(feishuDmAllowed(binding, dm('ou_owner', 'oc_other'))).toBe(false)
  expect(feishuDmAllowed(binding, dm('ou_friend', 'oc_friend'))).toBe(true)
  expect(feishuDmAllowed(binding, dm('ou_stranger'))).toBe(false)
})

it('reports a DM refusal only when the sender is not otherwise allowed', () => {
  expect(feishuDmRefusal(binding, dm('ou_stranger'))).toMatchObject({
    kind: 'dm',
    id: 'ou_stranger'
  })
  expect(feishuDmRefusal(binding, dm('ou_friend'))).toBeUndefined()
  expect(feishuDmRefusal(binding, dm('ou_owner', 'oc_owner'))).toBeUndefined()
})

it('keeps the owner conversation identity and gives each allowlisted DM its own', () => {
  const owner = dmKey(binding)
  expect(dmKey(binding, { chatId: 'oc_owner', sender: 'ou_owner' })).toEqual(owner)
  expect(dmKey(binding, { chatId: 'oc_friend', sender: 'ou_friend' })).not.toEqual(owner)
  expect(dmKey(binding, { chatId: 'oc_friend', sender: 'ou_friend' })).not.toEqual(
    dmKey(binding, { chatId: 'oc_other', sender: 'ou_friend' })
  )
})
