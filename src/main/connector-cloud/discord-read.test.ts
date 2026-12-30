// Real-wiring tests for `connector.act` Discord read and download calls against an HTTP fake cloud.
import { createServer } from 'node:http'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { CONNECTOR_ACTIONS_PATH } from '#shared/connector-action-contract'
import { CONNECTOR_CLOUD_SCOPED_ACTIONS_FEATURE } from '#shared/connector-cloud-features'
import { CONNECTOR_ACT_METHOD } from '../runtime/rpc/methods/connectors/connector-act'
import { requestConnector } from './connector-cloud-request'

const GUILD_ID = '710000000000000001'
const CHANNEL_ID = '710000000000000002'
const THREAD_ID = '710000000000000009'
const MSG_ID = '710000000000000101'
const OLDER_MSG_ID = '710000000000000099'
const FILE_ID = '710000000000000501'
const THREAD_REF = `discord:${GUILD_ID}:${CHANNEL_ID}:${THREAD_ID}`
const MSG_REF = `${THREAD_REF}:${MSG_ID}`
const OLDER_REF = `${THREAD_REF}:${OLDER_MSG_ID}`

const { botTurnForMock } = vi.hoisted(() => ({ botTurnForMock: vi.fn(async () => 'owner') }))
let wakingTarget: {
  key: { source: 'discord'; externalId: string }
  place?: string
  turnId?: number
} | null = null

vi.mock('../bots/chats/bot-session-tabs', () => ({
  botOfSession: (bots: unknown, sessionId: string) =>
    bots && sessionId === 'session-1' ? { id: 'bot-1', name: 'Scout' } : null
}))
vi.mock('../bots/turns/bot-turn-for', () => ({ botTurnFor: botTurnForMock }))
// The shared teammate has full access: the read is for nobody else.
vi.mock('../bots/turns/bot-read-for', () => ({
  whomReadIsFor: async () => ({
    ...((await botTurnForMock()) === 'owner' ? { turnFor: 'owner' } : {}),
    whom: { kind: 'owner' }
  }),
  turnPersonOf: () => undefined
}))

type ActionRequestLog = {
  v?: number
  botId?: string
  source?: string
  verb?: string
  ref?: string
  args?: Record<string, unknown>
  conversation?: { source: string; externalId: string }
  turnId?: number
  turnFor?: string
}

let cloudOrigin = ''
let closeServer: (() => Promise<void>) | undefined
let actionHandler: (body: ActionRequestLog) => { status: number; body: unknown } = () => ({
  status: 200,
  body: { ok: true, result: { messages: [] } }
})
const actionRequests: ActionRequestLog[] = []

beforeAll(async () => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method === 'POST' && url.pathname === CONNECTOR_ACTIONS_PATH) {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const parsed: ActionRequestLog = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        actionRequests.push(parsed)
        const reply = actionHandler(parsed)
        res.writeHead(reply.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(reply.body))
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('fake cloud server has no port')
  }
  cloudOrigin = `http://127.0.0.1:${address.port}`
  closeServer = () => new Promise((resolve) => server.close(() => resolve()))
})

afterAll(async () => {
  await closeServer?.()
})

beforeEach(() => {
  actionRequests.length = 0
  wakingTarget = null
  botTurnForMock.mockReset()
  botTurnForMock.mockResolvedValue('owner')
})

afterEach(() => {
  vi.restoreAllMocks()
})

function rpcContext(
  features: readonly string[] = ['actions', CONNECTOR_CLOUD_SCOPED_ACTIONS_FEATURE, 'files.direct']
) {
  const featureSet = new Set(features)
  const cloud = {
    cloudFeatures: () => featureSet,
    status: () => 'ready',
    isIdle: () => false,
    call: <TSchema extends z.ZodType>(
      path: string,
      body: unknown,
      schema: TSchema,
      options?: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; signal?: AbortSignal }
    ) =>
      requestConnector(
        {
          fetchImpl: globalThis.fetch,
          url: `${cloudOrigin}${path}`,
          body,
          token: 'test-token',
          ...options
        },
        schema
      )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CONNECTOR_ACT_METHOD reads only these runtime members.
  return {
    runtime: {
      parts: {
        bots: {
          lookAround: { botOfReplyOnly: () => null, botOfLook: () => null },
          getConnectorCloud: () => cloud,
          getExternalConversationSeam: () => ({ replyTarget: () => wakingTarget }),
          records: { enabled: () => true }
        },
        orchestration: { getOrchestrationDb: () => ({ getBotRequest: () => undefined }) }
      }
    }
  } as unknown as Parameters<typeof CONNECTOR_ACT_METHOD.handler>[1]
}

describe('connector.act Discord read wire contract', () => {
  it('forwards read paging, download stream, and waking conversation context to /v1/connector/actions', async () => {
    wakingTarget = {
      key: { source: 'discord', externalId: `${GUILD_ID}:${CHANNEL_ID}:${THREAD_ID}` },
      place: '#general',
      turnId: 1_700_000_000_000
    }
    actionHandler = () => ({
      status: 200,
      body: {
        ok: true,
        result: {
          target: { ref: THREAD_REF, label: '#general' },
          messages: [
            {
              ref: OLDER_REF,
              label: 'Alex: earlier screenshot',
              author: 'Alex',
              text: 'earlier screenshot',
              at: 1_700_000_000_000,
              files: [{ id: FILE_ID, name: 'bug.png', type: 'image/png', size: 1234 }]
            }
          ],
          before: OLDER_REF
        }
      }
    })

    const readResult = await CONNECTOR_ACT_METHOD.handler(
      CONNECTOR_ACT_METHOD.params.parse({
        sessionId: 'session-1',
        source: 'discord',
        verb: 'read',
        ref: THREAD_REF,
        args: { limit: 20, before: MSG_REF }
      }),
      rpcContext()
    )

    expect(readResult).toMatchObject({
      ok: true,
      result: { target: { ref: THREAD_REF, label: '#general' }, before: OLDER_REF }
    })
    expect(actionRequests).toEqual([
      {
        v: 1,
        botId: 'bot-1',
        source: 'discord',
        verb: 'read',
        ref: THREAD_REF,
        args: { limit: 20, before: MSG_REF },
        conversation: { source: 'discord', externalId: `${GUILD_ID}:${CHANNEL_ID}:${THREAD_ID}` },
        turnId: 1_700_000_000_000,
        turnFor: 'owner'
      }
    ])
  })

  it('omits owner turnFor on shared-teammate Discord reads while keeping conversation and turnId', async () => {
    botTurnForMock.mockResolvedValueOnce('teammate')
    wakingTarget = {
      key: { source: 'discord', externalId: `${GUILD_ID}:${CHANNEL_ID}` },
      place: '#general',
      turnId: 1_700_000_005_000
    }
    const discordUrl = `https://discord.com/channels/${GUILD_ID}/${CHANNEL_ID}/${MSG_ID}`
    actionHandler = () => ({
      status: 200,
      body: {
        ok: true,
        result: {
          target: { ref: MSG_REF, label: 'bug.png' },
          download: {
            id: FILE_ID,
            name: 'bug.png',
            type: 'image/png',
            size: 1234,
            url: `${cloudOrigin}/files/discord`,
            ticket: 'payload.hmac'
          }
        }
      }
    })

    const result = await CONNECTOR_ACT_METHOD.handler(
      CONNECTOR_ACT_METHOD.params.parse({
        sessionId: 'session-1',
        source: 'discord',
        verb: 'read',
        ref: discordUrl,
        args: { download: FILE_ID, stream: true }
      }),
      rpcContext()
    )

    expect(result).toMatchObject({
      ok: true,
      result: {
        download: { id: FILE_ID, url: `${cloudOrigin}/files/discord`, ticket: 'payload.hmac' }
      }
    })
    expect(actionRequests).toEqual([
      {
        v: 1,
        botId: 'bot-1',
        source: 'discord',
        verb: 'read',
        ref: discordUrl,
        args: { download: FILE_ID, stream: true },
        conversation: { source: 'discord', externalId: `${GUILD_ID}:${CHANNEL_ID}` },
        turnId: 1_700_000_005_000
      }
    ])
  })

  it.each([
    ['not_found', 'That message was deleted or has no such file.'],
    ['not_reachable', 'Missing Read Message History permission in that Discord channel.'],
    [
      'missing_intent',
      'Discord returned empty message content because the Message Content intent is not enabled.'
    ],
    ['invalid_ref', 'Pass a Discord ref (discord:<guildId>:<channelId>).'],
    ['invalid_args', 'Pass a Discord message ref to --download.'],
    ['not_connected', 'This bot is not connected to that Discord server.'],
    ['unavailable', "Discord didn't answer; try again in a moment."],
    ['unsupported', "post isn't available in discord yet."]
  ])('passes cloud refusal %s straight through to the CLI', async (refusal, message) => {
    actionHandler = () => ({
      status: 200,
      body: { ok: false, refusal, message }
    })

    const result = await CONNECTOR_ACT_METHOD.handler(
      CONNECTOR_ACT_METHOD.params.parse({
        sessionId: 'session-1',
        source: 'discord',
        verb: 'read',
        ref: MSG_REF,
        args: {}
      }),
      rpcContext()
    )

    expect(result).toEqual({ ok: false, refusal, message })
  })

  it('refuses cleanly before calling an older cloud that lacks actions.source or files.direct', async () => {
    await expect(
      CONNECTOR_ACT_METHOD.handler(
        CONNECTOR_ACT_METHOD.params.parse({
          sessionId: 'session-1',
          source: 'discord',
          verb: 'read',
          ref: THREAD_REF,
          args: {}
        }),
        rpcContext(['actions', 'files.direct'])
      )
    ).rejects.toMatchObject({
      code: 'cloud_lacks_actions',
      message: expect.stringContaining('Discord')
    })

    await expect(
      CONNECTOR_ACT_METHOD.handler(
        CONNECTOR_ACT_METHOD.params.parse({
          sessionId: 'session-1',
          source: 'discord',
          verb: 'read',
          ref: MSG_REF,
          args: { download: FILE_ID, stream: true }
        }),
        rpcContext(['actions', CONNECTOR_CLOUD_SCOPED_ACTIONS_FEATURE])
      )
    ).rejects.toMatchObject({
      code: 'cloud_lacks_direct_files'
    })
    expect(actionRequests).toHaveLength(0)
  })
})
