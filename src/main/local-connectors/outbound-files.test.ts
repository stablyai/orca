// Real-wiring tests: connector.reply RPC -> sendLocalFiles -> LarkBridge/LarkRestClient -> FakeLarkServer.
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConnectorReply } from '../../shared/rpc-contract/connectors/connector-params'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { queueLocalReply } from '../external-conversations/local-connector-replies'
import { FakeLarkServer, type FakeLarkAppConfig } from '../lark/__tests__/fake-lark-server'
import { LarkBridge } from '../lark/lark-bridge'
import { larkConversationExternalId } from '../lark/lark-message-text'
import { LarkRestClient } from '../lark/lark-rest-client'
import type { LarkRouter } from '../lark/lark-router'
import { LarkStateStore } from '../lark/lark-state-store'
import {
  enqueueFilledJournalConnectorReply,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/journal-domain-schema'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { CONNECTOR_METHODS } from '../runtime/rpc/methods/connectors/connector'
import { mapRuntimeError } from '../runtime/rpc/responses/rpc-response'
import Database from '../sqlite/sync-database'

const SESSION_ID = '88888888-8888-4888-8888-888888888888'
const APP_ID = 'cli_90a1b2c3d4e50001'
const BOT = { id: 'bot-wren', folderWorkspaceId: 'folder-wren' }
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1])

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: real connector.reply handler invoked through RPC schema + error mapper.
const replyHandler = CONNECTOR_METHODS.find((m) => m.name === 'connector.reply')!.handler as (
  params: unknown,
  context: unknown
) => Promise<unknown>

describe('local connector outbound files (RPC -> shared owner -> Feishu REST)', () => {
  let dir: string
  let db: Database
  let server: FakeLarkServer
  let appConfig: FakeLarkAppConfig
  let stateStore: LarkStateStore
  let bridge: LarkBridge
  let journal: ConnectorReplyJournal
  let replySeq: number

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-outbound-files-'))
    db = new Database(join(dir, 'journal.db'))
    migrateJournalDomainSchema(db)
    replySeq = 0
    journal = {
      read: async () => readJournalConnectorReplies(db),
      readOwed: async (account, after, limit) =>
        readOwedJournalConnectorReplies(db, account, after, limit),
      fillOutcomes: async () => false,
      enqueueFilled: async (row) => enqueueFilledJournalConnectorReply(db, row),
      sent: async (keys) => sentJournalConnectorReplies(db, keys, 1_800_000_000_000)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: connector.reply reads only connectorReplies().
    setStructuredAgentSessionHost({ deps: { store: { connectorReplies: () => journal } } } as never)

    server = new FakeLarkServer()
    appConfig = {
      appId: APP_ID,
      appSecret: 'sec_wren',
      botOpenId: 'ou_bot_wren',
      botName: 'Wren',
      sendErrors: [],
      fileUploadErrors: [],
      imageUploadErrors: []
    }
    server.registerApp(appConfig)
    await server.start()

    stateStore = new LarkStateStore(':memory:')
    const restClient = new LarkRestClient({
      appId: APP_ID,
      appSecret: 'sec_wren',
      region: 'lark',
      baseUrl: server.baseUrl
    })
    bridge = new LarkBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bridge only needs replyJournal + client for drain/sendFiles.
      seam: () => null as unknown as ExternalConversationSeam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused host stub.
      host: () => ({}) as never,
      stateStore,
      getClient: (id) => (id === APP_ID ? restClient : null),
      listConnectedAppIds: () => [APP_ID],
      getBotNameForApp: () => 'Wren',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused router stub.
      getRouter: () => ({}) as LarkRouter,
      replyJournal: () => journal
    })
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    bridge.stopWatching()
    stateStore.close()
    await server.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  function makeRpc(
    key: { source: 'lark' | 'telegram' | 'imessage' | 'slack'; externalId: string },
    options?: {
      larkHost?: { bridge: LarkBridge; repliesFilled: () => void } | null
      telegramHost?: {
        bridge: { sendFiles: (...args: never[]) => Promise<{ sent: number; failed?: string }> }
        repliesFilled: () => void
      } | null
    }
  ) {
    const runtime = {
      bots: { enabled: () => true, list: () => [BOT] },
      getExternalConversationSeam: () => ({
        replyTarget: () => ({
          key,
          turnId: 1,
          worktreeId: folderWorkspaceKey(BOT.folderWorkspaceId),
          bot: { kind: 'bot', botId: BOT.id },
          place: `the ${key.source} DM`
        })
      }),
      getConnectorCloud: () => null,
      larkHost:
        options && 'larkHost' in options
          ? options.larkHost
          : { bridge, repliesFilled: () => void bridge.drainReplies(APP_ID) },
      ...(options && 'telegramHost' in options ? { telegramHost: options.telegramHost } : {})
    }
    return async (input: { text?: string; files: string[]; replyId?: string }) => {
      const replyId = input.replyId ?? `reply-${++replySeq}`
      const params = {
        sessionId: SESSION_ID,
        replyId,
        ...(input.text ? { text: input.text } : {}),
        files: input.files.map((p) => ({ path: p, name: basename(p) }))
      }
      try {
        return {
          ok: true as const,
          result: await replyHandler(ConnectorReply.parse(params), { runtime })
        }
      } catch (error: unknown) {
        return {
          ok: false as const,
          error: mapRuntimeError('rep-1', { runtimeId: 'rt-1' }, error).error
        }
      }
    }
  }

  it('drains earlier queued words before sending image and typed file messages over real Feishu REST', async () => {
    const extId = larkConversationExternalId(APP_ID, 'oc_dm_wren')
    await queueLocalReply(journal, {
      paneKey: `chat:${SESSION_ID}`,
      replyId: 'earlier-words',
      key: { source: 'lark', externalId: extId },
      text: 'Working on the bundle…',
      turnId: 1
    })
    const imgPath = join(dir, 'chart.png')
    const pdfPath = join(dir, 'report.pdf')
    const txtPath = join(dir, 'notes.txt')
    writeFileSync(imgPath, PNG_BYTES)
    writeFileSync(pdfPath, '%PDF-1.4 fake pdf')
    writeFileSync(txtPath, 'plain notes')

    const call = makeRpc({ source: 'lark', externalId: extId })
    const res = await call({ text: 'Attached the files.', files: [imgPath, pdfPath, txtPath] })
    expect(res).toEqual({
      ok: true,
      result: { status: 'posted', place: 'the lark DM', local: true, files: 3, posts: 3 }
    })
    expect(server.imageUploads).toEqual([{ fileName: 'chart.png', imageKey: 'img_v2_1' }])
    expect(server.uploads).toEqual([
      { fileName: 'report.pdf', fileKey: 'file_v2_1', fileType: 'pdf' },
      { fileName: 'notes.txt', fileKey: 'file_v2_2', fileType: 'stream' }
    ])
    expect(server.ops.map((op) => op.msgType)).toEqual([
      'interactive',
      'interactive',
      'image',
      'file',
      'file'
    ])
    const textContents = server.ops.slice(0, 2).map((op) => op.content ?? '')
    expect(textContents.some((c) => c.includes('Working on the bundle'))).toBe(true)
    expect(textContents.some((c) => c.includes('Attached the files.'))).toBe(true)
    expect(server.ops[2]!.content).toBe(JSON.stringify({ image_key: 'img_v2_1' }))
    expect(server.ops[3]!.content).toBe(JSON.stringify({ file_key: 'file_v2_1' }))
    expect(server.ops[4]!.content).toBe(JSON.stringify({ file_key: 'file_v2_2' }))
    const fileUuids = server.ops.slice(2).map((op) => op.uuid!)
    expect(new Set(fileUuids).size).toBe(3)
    expect(fileUuids.every((u) => u.length <= 50)).toBe(true)

    // File-only reply still drains earlier queued words before posting the file.
    await queueLocalReply(journal, {
      paneKey: `chat:${SESSION_ID}`,
      replyId: 'queued-before-file-only',
      key: { source: 'lark', externalId: extId },
      text: 'Summary before file',
      turnId: 2
    })
    expect(await call({ files: [pdfPath] })).toEqual({
      ok: true,
      result: { status: 'posted', place: 'the lark DM', local: true, files: 1, posts: 1 }
    })
    expect(server.ops.slice(5).map((op) => op.msgType)).toEqual(['interactive', 'file'])
    expect(server.ops[5]!.content).toContain('Summary before file')
  })

  it('falls back to file upload when Feishu refuses an image, and sends >10 MB images directly as files', async () => {
    const extId = larkConversationExternalId(APP_ID, 'oc_dm_wren')
    const gifPath = join(dir, 'huge.gif')
    writeFileSync(gifPath, Buffer.from('GIF89a000000'))
    appConfig.imageUploadErrors!.push({
      httpStatus: 400,
      code: 234007,
      msg: 'image resolution too large'
    })

    const bigPngPath = join(dir, 'big.png')
    writeFileSync(bigPngPath, PNG_BYTES)
    truncateSync(bigPngPath, 11 * 1024 * 1024)

    const call = makeRpc({ source: 'lark', externalId: extId })
    expect((await call({ files: [gifPath, bigPngPath] })).ok).toBe(true)
    expect(server.imageUploads).toEqual([])
    expect(server.uploads).toEqual([
      { fileName: 'huge.gif', fileKey: 'file_v2_1', fileType: 'stream' },
      { fileName: 'big.png', fileKey: 'file_v2_2', fileType: 'stream' }
    ])
    expect(server.ops.map((op) => op.msgType)).toEqual(['file', 'file'])
  })

  it('uploads .mp4 and .opus attachments as stream when sending them as Feishu file messages (#81582)', async () => {
    const extId = larkConversationExternalId(APP_ID, 'oc_dm_wren')
    const mp4Path = join(dir, 'demo-clip.mp4')
    const upperMp4Path = join(dir, 'DEMO-UPPER.MP4')
    const opusPath = join(dir, 'voice-note.opus')
    const pdfPath = join(dir, 'summary.pdf')
    writeFileSync(mp4Path, Buffer.from('\x00\x00\x00\x18ftypmp42'))
    writeFileSync(upperMp4Path, Buffer.from('\x00\x00\x00\x18ftypisom'))
    writeFileSync(opusPath, Buffer.from('OggSfakeopus'))
    writeFileSync(pdfPath, '%PDF-1.4 fake pdf')

    const call = makeRpc({ source: 'lark', externalId: extId })
    const res = await call({ files: [mp4Path, upperMp4Path, opusPath, pdfPath] })
    expect(res).toEqual({
      ok: true,
      result: { status: 'posted', place: 'the lark DM', local: true, files: 4, posts: 4 }
    })
    expect(server.uploads).toEqual([
      { fileName: 'demo-clip.mp4', fileKey: 'file_v2_1', fileType: 'stream' },
      { fileName: 'DEMO-UPPER.MP4', fileKey: 'file_v2_2', fileType: 'stream' },
      { fileName: 'voice-note.opus', fileKey: 'file_v2_3', fileType: 'stream' },
      { fileName: 'summary.pdf', fileKey: 'file_v2_4', fileType: 'pdf' }
    ])
    expect(server.ops.map((op) => [op.msgType, op.content])).toEqual([
      ['file', JSON.stringify({ file_key: 'file_v2_1' })],
      ['file', JSON.stringify({ file_key: 'file_v2_2' })],
      ['file', JSON.stringify({ file_key: 'file_v2_3' })],
      ['file', JSON.stringify({ file_key: 'file_v2_4' })]
    ])
  })

  it('refuses empty, oversized (>30 MB), and >10 file replies upfront without posting anything', async () => {
    const extId = larkConversationExternalId(APP_ID, 'oc_dm_wren')
    const emptyPath = join(dir, 'empty.txt')
    const hugePath = join(dir, 'huge.bin')
    writeFileSync(emptyPath, '')
    writeFileSync(hugePath, 'x')
    truncateSync(hugePath, 31 * 1024 * 1024)

    const call = makeRpc({ source: 'lark', externalId: extId })
    const emptyRes = await call({ files: [emptyPath] })
    expect(emptyRes.ok).toBe(false)
    if (!emptyRes.ok) {
      expect(emptyRes.error.message).toMatch(/the file is empty\. Nothing was posted\./)
    }
    const hugeRes = await call({ files: [hugePath] })
    expect(hugeRes.ok).toBe(false)
    if (!hugeRes.ok) {
      expect(hugeRes.error.message).toMatch(/accepts files up to 30 MB\. Nothing was posted\./)
    }
    const okPath = join(dir, 'ok.txt')
    writeFileSync(okPath, 'ok')
    expect((await call({ files: Array.from({ length: 11 }, () => okPath) })).ok).toBe(false)
    expect(server.ops).toEqual([])
    expect(server.uploads).toEqual([])
  })

  it('maps permission refusal, upload failure, and unknown send outcome without retrying unknown sends', async () => {
    const extId = larkConversationExternalId(APP_ID, 'oc_dm_wren')
    const docPath = join(dir, 'spec.pdf')
    writeFileSync(docPath, '%PDF-1.4 spec')
    const call = makeRpc({ source: 'lark', externalId: extId })

    appConfig.fileUploadErrors!.push({
      httpStatus: 403,
      code: 99991672,
      msg: 'missing im:resource'
    })
    const permRes = await call({ files: [docPath] })
    expect(permRes.ok).toBe(false)
    if (!permRes.ok) {
      expect(permRes.error.message).toMatch(
        /Ask your owner to check the app's file permissions in Feishu \/ Lark/
      )
    }

    const offlineCall = makeRpc({ source: 'lark', externalId: extId }, { larkHost: null })
    const offlineRes = await offlineCall({ files: [docPath] })
    expect(offlineRes.ok).toBe(false)
    if (!offlineRes.ok) {
      expect(offlineRes.error.message).toMatch(/nothing was posted\. Try again in a moment\./)
    }

    // Message send 500 -> unknown_outcome; must NOT retry the message send.
    appConfig.sendErrors!.push({ httpStatus: 500, code: 500, msg: 'gateway reset' })
    const unknownRes = await call({ files: [docPath] })
    expect(unknownRes.ok).toBe(false)
    if (!unknownRes.ok) {
      expect(unknownRes.error.code).toBe('connector_post_unknown')
      expect(unknownRes.error.message).toMatch(/may have been sent/)
    }
    expect(server.ops).toEqual([])
  })

  it('names what already posted when a reply with text or multiple files fails partway through', async () => {
    const extId = larkConversationExternalId(APP_ID, 'oc_dm_wren')
    const imgA = join(dir, 'a.png')
    const imgB = join(dir, 'b.png')
    const pdfPath = join(dir, 'c.pdf')
    writeFileSync(imgA, PNG_BYTES)
    writeFileSync(imgB, PNG_BYTES)
    writeFileSync(pdfPath, '%PDF-1.4 c')
    const call = makeRpc({ source: 'lark', externalId: extId })

    // Text + 1 file that fails: tells bot the text already posted.
    appConfig.fileUploadErrors!.push({ httpStatus: 400, code: 234001, msg: 'bad file' })
    const textOnlyPosted = await call({ text: 'Here is the file', files: [pdfPath] })
    expect(textOnlyPosted.ok).toBe(false)
    if (!textOnlyPosted.ok) {
      expect(textOnlyPosted.error.message).toMatch(
        /Feishu \/ Lark refused c\.pdf\. Already posted: the text; send only the rest\./
      )
    }

    // Text + 3 files where 3rd fails: names text and both posted files.
    appConfig.fileUploadErrors!.push({ httpStatus: 400, code: 234001, msg: 'bad file' })
    const partial = await call({ text: 'Bundle incoming', files: [imgA, imgB, pdfPath] })
    expect(partial.ok).toBe(false)
    if (!partial.ok) {
      expect(partial.error.message).toMatch(
        /Feishu \/ Lark refused c\.pdf\. Already posted: the text and a\.png, b\.png; send only the rest\./
      )
    }

    // 2 files where 2nd hits unknown_outcome: tells bot to check chat and names the 1st file.
    appConfig.sendErrors!.push({
      msgType: 'file',
      httpStatus: 500,
      code: 500,
      msg: 'gateway reset'
    })
    const unknown = await call({ files: [imgA, pdfPath] })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) {
      expect(unknown.error.message).toMatch(
        /may have been sent\. Check the chat before trying again\. Already posted: a\.png\./
      )
    }
  })

  it('updates iMessage non-file refusal copy and redirects Slack files to cloud upload', async () => {
    const filePath = join(dir, 'report.txt')
    writeFileSync(filePath, 'hello')

    // Non-file review notes on iMessage now advertise --text and --file without mentioning Discord.
    const reviewRes = await replyHandler(
      ConnectorReply.parse({
        sessionId: SESSION_ID,
        replyId: `rep_${++replySeq}`,
        text: 'Line note',
        review: { comments: [{ path: 'src/a.ts', line: 1, body: 'note' }] }
      }),
      {
        runtime: {
          bots: { enabled: () => true, list: () => [BOT] },
          getExternalConversationSeam: () => ({
            replyTarget: () => ({
              key: { source: 'imessage', externalId: 'imessage:gen-1' },
              worktreeId: folderWorkspaceKey(BOT.folderWorkspaceId),
              bot: { kind: 'bot', botId: BOT.id },
              place: 'your iMessage chat',
              turnId: 1
            })
          })
        }
      }
    )
      .then((result) => ({ ok: true as const, result }))
      .catch((error: unknown) => ({
        ok: false as const,
        error: mapRuntimeError('rep-1', { runtimeId: 'rt-1' }, error).error
      }))
    expect(reviewRes.ok).toBe(false)
    if (!reviewRes.ok) {
      expect(reviewRes.error.code).toBe('local_connector_text_only')
      expect(reviewRes.error.message).toContain('takes --text and --file')
      expect(reviewRes.error.message).not.toContain('Discord')
    }

    const slackRes = await makeRpc({ source: 'slack', externalId: 'T1:C1:1700.0001' })({
      files: [filePath]
    })
    expect(slackRes.ok).toBe(false)
    if (!slackRes.ok) {
      expect(slackRes.error.code).toBe('cloud_files_redirect')
    }
  })

  it('reports queued text (not posted) on unreachable', async () => {
    const filePath = join(dir, 'report.txt')
    writeFileSync(filePath, 'hello')
    const tgExtId = 'telegram:100001001:42:dm'
    const unreachCall = makeRpc(
      { source: 'telegram', externalId: tgExtId },
      {
        telegramHost: {
          bridge: {
            sendFiles: async () => ({ sent: 0, failed: 'unreachable' })
          },
          repliesFilled: () => {}
        }
      }
    )
    const unreach = await unreachCall({
      text: 'Summary text',
      files: [filePath],
      replyId: 'rep-unreach-text-1'
    })
    expect(unreach.ok).toBe(false)
    if (!unreach.ok) {
      expect(unreach.error.message).toContain('Queued: the text; send only the rest.')
      expect(unreach.error.message).not.toContain('Already posted: the text')
    }
  })
})
