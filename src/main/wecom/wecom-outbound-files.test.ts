// Real-wiring tests: connector.reply RPC -> sendLocalFiles -> WeComBridge -> three-step upload -> FakeWeComServer.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { CONNECTOR_METHODS } from '../runtime/rpc/methods/connectors/connector'
import { FakeWeComServer } from './__tests__/fake-wecom-server'
import { WeComBridge } from './wecom-bridge'
import { WeComStateStore } from './wecom-state-store'
import { WeComWsClient } from './wecom-ws-client'

const BOT_ID = 'test_wecom_bot'
const SECRET = 'TEST_ONLY_secret'
const EXTERNAL_ID = `wecom:${BOT_ID}:u:u1`
const SESSION_ID = '99999999-9999-4999-8999-999999999999'
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1])
const FILE_BYTES = Buffer.from('orca wecom outbound file test')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real connector.reply handler invoked through RPC schema.
const replyHandler = CONNECTOR_METHODS.find((m) => m.name === 'connector.reply')!.handler as (
  params: unknown,
  context: unknown
) => Promise<unknown>

describe('WeCom outbound files (RPC -> shared owner -> three-step upload)', () => {
  let dir: string
  let server: FakeWeComServer
  let stateStore: WeComStateStore
  let bridge: WeComBridge
  let client: WeComWsClient

  beforeEach(async () => {
    setStructuredAgentSessionHost(null)
    dir = mkdtempSync(join(tmpdir(), 'orca-wecom-outbound-files-'))
    writeFileSync(join(dir, 'picture.png'), PNG_BYTES)
    writeFileSync(join(dir, 'note.txt'), FILE_BYTES)
    server = await FakeWeComServer.listen()
    stateStore = new WeComStateStore(join(dir, 'state.json'))
    stateStore.recordPlace(BOT_ID, EXTERNAL_ID, 'single', 'u1')
    client = new WeComWsClient({
      wecomBotId: BOT_ID,
      secret: SECRET,
      url: server.url,
      limits: { handshakeTimeoutMs: 2_000, pingIntervalMs: 40, replyAckTimeoutMs: 500 },
      onMessage: () => undefined
    })
    bridge = new WeComBridge(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bridge needs no seam for sendFiles.
        seam: () => null as unknown as ExternalConversationSeam,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused host stub.
        host: () => ({}) as never,
        stateStore,
        getClient: (id) => (id === BOT_ID ? client : null),
        listConnectedBotIds: () => [BOT_ID],
        getBot: () => null,
        getInstallationId: () => undefined,
        replyJournal: () => null
      },
      {
        stateStore,
        getBot: () => null,
        getLink: () => null,
        pairOwner: async () => false
      }
    )
    await client.start()
  })

  afterEach(async () => {
    client.close()
    bridge.stopWatching()
    await stateStore.flush().catch(() => undefined)
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const rpc = (files: { path: string; name: string }[]) =>
    replyHandler(
      { sessionId: SESSION_ID, replyId: 'reply_1', files },
      {
        runtime: {
          parts: {
            bots: {
              getExternalConversationSeam: () => ({
                replyTarget: () => ({
                  key: { source: 'wecom', externalId: EXTERNAL_ID },
                  turnId: 1,
                  worktreeId: 'folder:test',
                  place: 'the WeCom DM'
                })
              }),
              records: { enabled: () => false },
              getConnectorCloud: () => null,
              wecomHost: { bridge, repliesFilled: () => undefined }
            }
          }
        },
        orchestrationCaller: undefined
      }
    )

  it('uploads a picture and a file, then pushes each as a media message', async () => {
    const result = await rpc([
      { path: join(dir, 'picture.png'), name: 'picture.png' },
      { path: join(dir, 'note.txt'), name: 'note.txt' }
    ])
    expect(result).toEqual({
      status: 'posted',
      place: 'the WeCom DM',
      local: true,
      files: 2,
      posts: 2
    })

    const init = server.commands('aibot_upload_media_init')
    expect(init).toHaveLength(2)
    expect(init[0]?.body).toMatchObject({
      type: 'image',
      filename: 'picture.png',
      total_size: PNG_BYTES.length,
      total_chunks: 1
    })
    expect(init[1]?.body).toMatchObject({
      type: 'file',
      filename: 'note.txt',
      total_size: FILE_BYTES.length,
      total_chunks: 1
    })
    expect(server.commands('aibot_upload_media_chunk')).toHaveLength(2)
    expect(server.commands('aibot_upload_media_finish')).toHaveLength(2)
    expect(server.uploadedMedia().map((media) => media.bytes.toString('hex'))).toEqual([
      PNG_BYTES.toString('hex'),
      FILE_BYTES.toString('hex')
    ])

    const mediaIds = server.uploadedMedia().map((media) => media.mediaId)
    const sent = server.commands('aibot_send_msg').map((frame) => frame.body)
    expect(sent).toEqual([
      { chatid: 'u1', msgtype: 'image', image: { media_id: mediaIds[0] } },
      { chatid: 'u1', msgtype: 'file', file: { media_id: mediaIds[1] } }
    ])
  })

  it('reports a refused upload instead of claiming the file was sent', async () => {
    server.refuseUploadFinish()
    await expect(rpc([{ path: join(dir, 'note.txt'), name: 'note.txt' }])).rejects.toMatchObject({
      code: 'connector_refused'
    })
    expect(server.commands('aibot_send_msg')).toHaveLength(0)
  })

  it('refuses a file beyond the upload limit before opening an upload', async () => {
    const big = join(dir, 'big.bin')
    writeFileSync(big, Buffer.alloc(21 * 1024 * 1024))
    await expect(rpc([{ path: big, name: 'big.bin' }])).rejects.toMatchObject({
      code: 'connector_invalid_request'
    })
    expect(server.commands('aibot_upload_media_init')).toHaveLength(0)
  })
})
