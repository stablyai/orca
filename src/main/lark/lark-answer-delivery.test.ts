import { afterEach, describe, expect, it } from 'vitest'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { deliverLarkAnswer } from './lark-answer-delivery'
import { LarkRestClient } from './lark-rest-client'

const APP_ID = 'cli_a1b2c3d4e5f60001'
const APP_SECRET = 'sec_answer_delivery_1'

const longAnswer = () => {
  const body = 'A'.repeat(26_000)
  return { markdown: body, message: body, plain: body, file: body }
}

describe('deliverLarkAnswer overflow (>24 KB) delivery', () => {
  const servers: FakeLarkServer[] = []

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.close()
    }
  })

  async function setup(
    sendErrors?: { msgType?: string; httpStatus: number; code: number; msg: string }[]
  ) {
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_ID,
      appSecret: APP_SECRET,
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      sendErrors
    })
    await server.start()
    servers.push(server)
    const client = new LarkRestClient({
      appId: APP_ID,
      appSecret: APP_SECRET,
      region: 'lark',
      baseUrl: server.baseUrl
    })
    const target = { appId: APP_ID, botName: 'Scout', chatId: 'oc_dm_overflow', isGroup: false }
    return { server, client, target }
  }

  it('sends reply.md file before the interactive summary card and returns the summary card messageId', async () => {
    const { server, client, target } = await setup()
    const uuid48 = 'd'.repeat(48)

    const returnedId = await deliverLarkAnswer(client, target, longAnswer(), {
      replyInThreadDisabled: new Set(),
      uuid: uuid48
    })

    expect(server.uploads).toHaveLength(1)
    expect(server.uploads[0]!.fileName).toBe('reply.md')
    expect(server.ops.map((op) => op.msgType)).toEqual(['file', 'interactive'])
    expect(server.ops[1]!.content).toContain('reply.md')
    expect(returnedId).toBe(server.ops[1]!.messageId)

    const fileUuid = server.ops[0]!.uuid
    const cardUuid = server.ops[1]!.uuid
    expect(fileUuid).toMatch(/^act:[0-9a-f]{32}:file$/)
    expect(cardUuid).toMatch(/^act:[0-9a-f]{32}:card$/)
    expect(fileUuid!.length).toBeLessThanOrEqual(50)
    expect(cardUuid!.length).toBeLessThanOrEqual(50)
    expect(fileUuid).not.toBe(cardUuid)
  })

  it('does not send the summary card when the reply.md file send fails', async () => {
    const { server, client, target } = await setup([
      { msgType: 'file', httpStatus: 503, code: 503, msg: 'service unavailable' }
    ])

    await expect(
      deliverLarkAnswer(client, target, longAnswer(), {
        replyInThreadDisabled: new Set(),
        uuid: 'om_overflow_fail_file'
      })
    ).rejects.toThrow(/service unavailable/)

    expect(server.uploads).toHaveLength(1)
    expect(server.ops).toEqual([])
  })

  it('deduplicates the file message on retry when the summary card fails after reply.md succeeded', async () => {
    const { server, client, target } = await setup([
      { msgType: 'interactive', httpStatus: 503, code: 503, msg: 'service unavailable' }
    ])
    const uuid48 = 'r'.repeat(48)

    await expect(
      deliverLarkAnswer(client, target, longAnswer(), {
        replyInThreadDisabled: new Set(),
        uuid: uuid48
      })
    ).rejects.toThrow(/service unavailable/)
    expect(server.ops.map((op) => op.msgType)).toEqual(['file'])

    const returnedId = await deliverLarkAnswer(client, target, longAnswer(), {
      replyInThreadDisabled: new Set(),
      uuid: uuid48
    })
    expect(server.ops.map((op) => op.msgType)).toEqual(['file', 'interactive'])
    expect(returnedId).toBe(server.ops[1]!.messageId)
  })
})
