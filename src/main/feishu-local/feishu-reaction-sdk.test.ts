import type { Client } from '@larksuiteoapi/node-sdk'
import { expect, it, vi } from 'vitest'
import { addFeishuReaction, removeFeishuReaction } from './feishu-reaction-sdk'
import { FeishuReactionRequestError } from './feishu-transport'

it('finds the bot reaction when its id was lost', async () => {
  const list = vi.fn().mockResolvedValue({
    code: 0,
    data: {
      items: [
        {
          reaction_id: 'reaction_1',
          operator: { operator_id: 'cli_app', operator_type: 'app' }
        }
      ],
      has_more: false
    }
  })
  const remove = vi.fn().mockResolvedValue({ code: 0 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a minimal SDK client double for these reaction calls.
  const client = {
    im: { v1: { messageReaction: { list, delete: remove } } }
  } as unknown as Client

  await removeFeishuReaction(
    client,
    'om_message',
    'cli_app',
    undefined,
    new AbortController().signal
  )

  expect(list).toHaveBeenCalledWith({
    path: { message_id: 'om_message' },
    params: { reaction_type: 'OnIt', page_size: 50 }
  })
  expect(remove).toHaveBeenCalledWith({
    path: { message_id: 'om_message', reaction_id: 'reaction_1' }
  })
})

it('rejects malformed reaction ids and page tokens', async () => {
  const create = vi.fn().mockResolvedValue({
    code: 0,
    data: { reaction_id: 'bad reaction id' }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a minimal SDK client double for this response check.
  const createClient = {
    im: { v1: { messageReaction: { create } } }
  } as unknown as Client
  await expect(
    addFeishuReaction(createClient, 'om_message', 'OnIt', new AbortController().signal)
  ).rejects.toMatchObject({ definitive: false })

  const list = vi.fn().mockResolvedValue({
    code: 0,
    data: { items: [], has_more: true, page_token: 'bad page token' }
  })
  const remove = vi.fn().mockResolvedValue({ code: 0 })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a minimal SDK client double for this page-token check.
  const listClient = {
    im: { v1: { messageReaction: { list, delete: remove } } }
  } as unknown as Client
  await expect(
    removeFeishuReaction(
      listClient,
      'om_message',
      'cli_app',
      undefined,
      new AbortController().signal
    )
  ).rejects.toBeInstanceOf(FeishuReactionRequestError)
})
