import { expect, it } from 'vitest'
import { readDingTalkMessage } from './dingtalk-inbound-message'

const message = {
  msgtype: 'richText',
  msgId: 'm',
  senderStaffId: 'sender',
  conversationType: '2',
  conversationId: 'group',
  senderCorpId: 'org',
  chatbotCorpId: 'org',
  isInAtList: true,
  content: {
    richText: [
      { text: '  pair ' },
      { type: 'picture', downloadCode: 'private' },
      null,
      { text: 'these\n' },
      { text: 'files  ' }
    ]
  }
}

it('keeps rich text spacing and line breaks while omitting images and missing nodes', () => {
  expect(readDingTalkMessage(message)).toMatchObject({
    text: 'pair these\nfiles',
    target: { kind: 'group', id: 'group' }
  })
  expect(
    readDingTalkMessage({ ...message, conversationType: '1', isInAtList: false })
  ).toMatchObject({
    text: 'pair these\nfiles',
    target: { kind: 'dm', id: 'sender' }
  })
})

it('requires a same-organization mention and nonempty text for rich group messages', () => {
  for (const invalid of [
    { senderCorpId: 'other' },
    { chatbotCorpId: undefined, senderCorpId: undefined },
    { isInAtList: false },
    { isInAtList: 'true' },
    { msgtype: 'picture' },
    { content: { richText: [{ type: 'picture' }, { text: 42 }, { text: '  ' }] } },
    { content: { richText: 'not an array' } }
  ]) {
    expect(readDingTalkMessage({ ...message, ...invalid })).toBeUndefined()
  }
})
