import { expect, it } from 'vitest'
import { readFeishuGroupMessage, readFeishuGroupRefusal } from './feishu-message'

const APP_ID = 'cli_example'
const BOT = 'ou_bot'

function event(mentions: unknown[], content = '@_user_1 hello') {
  return {
    app_id: APP_ID,
    event_id: 'event_1',
    tenant_key: 'tenant',
    sender: {
      sender_type: 'user',
      tenant_key: 'tenant',
      sender_id: { open_id: 'ou_sender' }
    },
    message: {
      message_id: 'om_message',
      chat_id: 'oc_chat',
      chat_type: 'group',
      message_type: 'text',
      create_time: '1800000000000',
      content: JSON.stringify({ text: content }),
      mentions
    }
  }
}

const POLICY = { chatIds: ['oc_chat'], senders: ['ou_sender'] }
const BOT_MENTION = { key: '@_user_1', id: { open_id: BOT } }

it('reads a bot mention when @all has a null id', () => {
  const message = readFeishuGroupMessage(
    event([{ key: '@_all', id: null }, BOT_MENTION]),
    APP_ID,
    BOT,
    POLICY
  )
  expect(message).toMatchObject({ content: 'hello', sender_id: 'ou_sender' })
})

it('reads a bot mention when @all omits its id', () => {
  const message = readFeishuGroupMessage(
    event([{ key: '@_all' }, BOT_MENTION]),
    APP_ID,
    BOT,
    POLICY
  )
  expect(message).toMatchObject({ content: 'hello', sender_id: 'ou_sender' })
})

it('reports a refused group mention alongside @all', () => {
  const refusal = readFeishuGroupRefusal(
    event([{ key: '@_all', id: null }, BOT_MENTION]),
    APP_ID,
    BOT,
    undefined
  )
  expect(refusal).toEqual({ refusal: { kind: 'group', id: 'oc_chat' } })
})
