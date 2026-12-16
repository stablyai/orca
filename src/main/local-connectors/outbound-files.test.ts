// Real-wiring tests: CLI bot reply --file -> connector.reply RPC -> sendLocalFiles -> LarkBridge/LarkRestClient -> FakeLarkServer.
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseArgs } from '../../cli/arguments/args'
import { BOT_REPLY_HANDLERS } from '../../cli/bots/bot-reply'
import { COMMAND_SPECS } from '../../cli/specs'
import type { HandlerContext } from '../../cli/dispatch/dispatch'
import { RuntimeClientError } from '../../cli/runtime/connection/types'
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

describe('local connector outbound files (CLI -> RPC -> shared owner -> Feishu REST)', () => {
  let dir: string
  let db: Database
  let server: FakeLarkServer
  let appConfig: FakeLarkAppConfig
  let stateStore: LarkStateStore
  let bridge: LarkBridge
  let journal: ConnectorReplyJournal
  let logs: string[]

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-outbound-files-'))
    db = new Database(join(dir, 'journal.db'))
    migrateJournalDomainSchema(db)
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

    logs = []
    vi.stubEnv('ORCA_AGENT_SESSION_ID', SESSION_ID)
    vi.stubEnv('ORCA_PANE_KEY', undefined)
    vi.stubEnv('ORCA_AGENT_PANE', undefined)
    vi.stubEnv('ORCA_CLI_CWD', undefined)
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '))
    })
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    setStructuredAgentSessionHost(null)
    bridge.stopWatching()
    stateStore.close()
    await server.close()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  function makeRpcClient(
    key: { source: 'lark' | 'telegram' | 'imessage' | 'slack'; externalId: string },
    options?: {
      onAct?: (params: unknown) => Promise<unknown>
      larkHost?: { bridge: LarkBridge; repliesFilled: () => void } | null
    }
  ) {
    const calls: { method: string; params: unknown; timeoutMs?: number }[] = []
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
          : { bridge, repliesFilled: () => void bridge.drainReplies(APP_ID) }
    }
    const call = async (method: string, params: unknown, opts?: { timeoutMs?: number }) => {
      calls.push({ method, params, timeoutMs: opts?.timeoutMs })
      if (method === 'connector.act' && options?.onAct) {
        return {
          id: 'act-1',
          ok: true as const,
          result: await options.onAct(params),
          _meta: { runtimeId: 'rt-1' }
        }
      }
      if (method !== 'connector.reply') {
        throw new Error(`Unexpected RPC method ${method}`)
      }
      try {
        const parsed = ConnectorReply.parse(params)
        const result = await replyHandler(parsed, { runtime })
        return { id: 'rep-1', ok: true as const, result, _meta: { runtimeId: 'rt-1' } }
      } catch (error: unknown) {
        const mapped = mapRuntimeError('rep-1', { runtimeId: 'rt-1' }, error)
        throw new RuntimeClientError(mapped.error.code, mapped.error.message)
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CLI handler only uses client.call.
    return { client: { call } as unknown as HandlerContext['client'], calls }
  }

  function runCli(client: HandlerContext['client'], argv: string[]) {
    const parsed = parseArgs(['bot', 'reply', ...argv], [['bot', 'reply']], COMMAND_SPECS)
    return BOT_REPLY_HANDLERS['bot reply']!({
      client,
      cwd: dir,
      json: false,
      flags: parsed.flags
    })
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

    const { client, calls } = makeRpcClient({ source: 'lark', externalId: extId })
    await runCli(client, [
      '--text',
      'Attached the files.',
      '--file',
      imgPath,
      '--file',
      pdfPath,
      '--file',
      txtPath
    ])

    expect(calls).toHaveLength(1)
    expect(calls[0]!.timeoutMs).toBeGreaterThanOrEqual(600_000)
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
    expect(logs.join('\n')).toContain('3 files, one message each, posted to the lark DM.')

    // File-only reply still drains earlier queued words before posting the file.
    await queueLocalReply(journal, {
      paneKey: `chat:${SESSION_ID}`,
      replyId: 'queued-before-file-only',
      key: { source: 'lark', externalId: extId },
      text: 'Summary before file',
      turnId: 2
    })
    await runCli(client, ['--file', pdfPath])
    expect(server.ops.slice(5).map((op) => op.msgType)).toEqual(['interactive', 'file'])
    expect(server.ops[5]!.content).toContain('Summary before file')
    expect(logs.join('\n')).toContain('The file posted to the lark DM.')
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

    const { client } = makeRpcClient({ source: 'lark', externalId: extId })
    await runCli(client, ['--file', gifPath, '--file', bigPngPath])

    expect(server.imageUploads).toEqual([])
    expect(server.uploads).toEqual([
      { fileName: 'huge.gif', fileKey: 'file_v2_1', fileType: 'stream' },
      { fileName: 'big.png', fileKey: 'file_v2_2', fileType: 'stream' }
    ])
    expect(server.ops.map((op) => op.msgType)).toEqual(['file', 'file'])
  })

  it('refuses empty, oversized (>30 MB), and >10 file replies upfront without posting anything', async () => {
    const extId = larkConversationExternalId(APP_ID, 'oc_dm_wren')
    const emptyPath = join(dir, 'empty.txt')
    const hugePath = join(dir, 'huge.bin')
    writeFileSync(emptyPath, '')
    writeFileSync(hugePath, 'x')
    truncateSync(hugePath, 31 * 1024 * 1024)

    const { client } = makeRpcClient({ source: 'lark', externalId: extId })
    await expect(runCli(client, ['--file', emptyPath])).rejects.toThrow(
      /the file is empty\. Nothing was posted\./
    )
    await expect(runCli(client, ['--file', hugePath])).rejects.toThrow(
      /accepts files up to 30 MB\. Nothing was posted\./
    )
    const okPath = join(dir, 'ok.txt')
    writeFileSync(okPath, 'ok')
    await expect(
      runCli(client, Array.from({ length: 11 }, () => ['--file', okPath]).flat())
    ).rejects.toThrow(/up to 10 files/)
    expect(server.ops).toEqual([])
    expect(server.uploads).toEqual([])
  })

  it('maps permission refusal, upload failure, and unknown send outcome without retrying unknown sends', async () => {
    const extId = larkConversationExternalId(APP_ID, 'oc_dm_wren')
    const docPath = join(dir, 'spec.pdf')
    writeFileSync(docPath, '%PDF-1.4 spec')
    const { client } = makeRpcClient({ source: 'lark', externalId: extId })

    appConfig.fileUploadErrors!.push({
      httpStatus: 403,
      code: 99991672,
      msg: 'missing im:resource'
    })
    await expect(runCli(client, ['--file', docPath])).rejects.toThrow(
      /ask your owner to check the app's file permissions in Feishu \/ Lark/
    )

    const { client: offlineClient } = makeRpcClient(
      { source: 'lark', externalId: extId },
      { larkHost: null }
    )
    await expect(runCli(offlineClient, ['--file', docPath])).rejects.toThrow(
      /nothing was posted\. Try again in a moment\./
    )

    // Message send 500 -> unknown_outcome; must NOT retry the message send.
    appConfig.sendErrors!.push({ httpStatus: 500, code: 500, msg: 'gateway reset' })
    const err = await runCli(client, ['--file', docPath]).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RuntimeClientError)
    if (err instanceof RuntimeClientError) {
      expect(err.code).toBe('connector_post_unknown')
      expect(err.message).toMatch(/may have been sent/)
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
    const { client } = makeRpcClient({ source: 'lark', externalId: extId })

    // Text + 1 file that fails: tells bot the text already posted.
    appConfig.fileUploadErrors!.push({ httpStatus: 400, code: 234001, msg: 'bad file' })
    await expect(runCli(client, ['--text', 'Here is the file', '--file', pdfPath])).rejects.toThrow(
      /Feishu \/ Lark refused c\.pdf\. Already posted: the text; send only the rest\./
    )

    // Text + 3 files where 3rd fails: names text and both posted files.
    appConfig.fileUploadErrors!.push({ httpStatus: 400, code: 234001, msg: 'bad file' })
    await expect(
      runCli(client, [
        '--text',
        'Bundle incoming',
        '--file',
        imgA,
        '--file',
        imgB,
        '--file',
        pdfPath
      ])
    ).rejects.toThrow(
      /Feishu \/ Lark refused c\.pdf\. Already posted: the text and a\.png, b\.png; send only the rest\./
    )

    // 2 files where 2nd hits unknown_outcome: tells bot to check chat and names the 1st file.
    appConfig.sendErrors!.push({
      msgType: 'file',
      httpStatus: 500,
      code: 500,
      msg: 'gateway reset'
    })
    await expect(runCli(client, ['--file', imgA, '--file', pdfPath])).rejects.toThrow(
      /may have been sent\. Check the chat before trying again\. Already posted: a\.png\./
    )
  })

  it('keeps refusing --file on Telegram and iMessage without mentioning Discord, and redirects Slack to direct upload', async () => {
    const filePath = join(dir, 'report.txt')
    writeFileSync(filePath, 'hello')

    for (const key of [
      { source: 'telegram' as const, externalId: 'telegram:1001:5001:dm' },
      { source: 'imessage' as const, externalId: 'imessage:gen-1' }
    ]) {
      const { client } = makeRpcClient(key)
      const err = await runCli(client, ['--file', filePath]).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(RuntimeClientError)
      if (err instanceof RuntimeClientError) {
        expect(err.code).toBe('local_connector_text_only')
        expect(err.message).toContain('takes only --text')
        expect(err.message).not.toContain('Discord')
      }
    }

    // Slack cloud conversation redirects connector.reply -> connector.act direct upload.
    const actVerbs: unknown[] = []
    const { client: slackClient } = makeRpcClient(
      { source: 'slack', externalId: 'T1:C1:1700.0001' },
      {
        onAct: async (params) => {
          actVerbs.push(params)
          return { ok: false, refusal: 'stopped_in_test', message: 'cloud direct path reached' }
        }
      }
    )
    await expect(runCli(slackClient, ['--file', filePath])).rejects.toThrow(
      'cloud direct path reached'
    )
    expect(actVerbs).toHaveLength(1)
  })
})
