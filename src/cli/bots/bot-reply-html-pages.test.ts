import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CONNECTOR_REPLY_HTML_PAGE_AS_FILE } from '../../shared/rpc-contract/connectors/connector-params'
import { dispatch, type HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import type { LocalFile } from '../slack/slack-action-files'
import { replyWithHtmlPages } from './bot-reply-html-pages'

const HTML = '  ~~~~` \tHTML title\r\n<!doctype html>\r\n<html><body>Report</body></html>\r\n  ~~~~'
const SESSION_ID = '55555555-5555-4555-8555-555555555555'
const POSTED = {
  id: 'reply',
  ok: true as const,
  result: { status: 'posted' },
  _meta: { runtimeId: 'test-runtime' }
}

type ReplyTransport = (method: string, params: unknown) => Promise<typeof POSTED>

function dispatchReply(text: string, call: ReplyTransport) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bot reply uses only call.
  const client = { call } as unknown as HandlerContext['client']
  return dispatch(['bot', 'reply'], {
    client,
    cwd: process.cwd(),
    json: false,
    flags: new Map([['text', text]])
  })
}

beforeEach(() => {
  vi.stubEnv('ORCA_AGENT_SESSION_ID', SESSION_ID)
  vi.stubEnv('ORCA_PANE_KEY', undefined)
  vi.stubEnv('ORCA_AGENT_PANE', undefined)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('sends typed prose without opting in to HTML attachments', async () => {
  const text = 'The report is ready.\n```ts\nconst format = "html"\n```'
  const call = vi.fn<ReplyTransport>().mockResolvedValueOnce(POSTED)

  await dispatchReply(text, call)

  expect(call.mock.calls.map(([method, params]) => [method, params])).toStrictEqual([
    ['connector.reply', { sessionId: SESSION_ID, replyId: expect.any(String), text }]
  ])
})

it('opts in for an HTML page and retries inline after staging fails before posting', async () => {
  const call = vi
    .fn<ReplyTransport>()
    .mockRejectedValueOnce(
      new RuntimeClientError(CONNECTOR_REPLY_HTML_PAGE_AS_FILE, 'Attach the HTML page')
    )
    .mockRejectedValueOnce(new Error('staging unavailable'))
    .mockResolvedValueOnce(POSTED)

  await dispatchReply(HTML, call)

  expect(call.mock.calls.map(([method, params]) => [method, params])).toStrictEqual([
    [
      'connector.reply',
      { sessionId: SESSION_ID, replyId: expect.any(String), text: HTML, pagesAsFiles: true }
    ],
    [
      'connector.act',
      {
        sessionId: SESSION_ID,
        verb: 'reply',
        args: {
          upload: { name: 'page.html', size: expect.any(Number) },
          stage: true,
          postId: expect.any(String)
        }
      }
    ],
    ['connector.reply', { sessionId: SESSION_ID, replyId: expect.any(String), text: HTML }]
  ])
})

it('names an HTML page from a title outside ASCII', async () => {
  const text =
    '```html\n<!doctype html>\n<html><head><title>주간 보고서: 12월</title></head><body>Report</body></html>\n```'
  const call = vi
    .fn<ReplyTransport>()
    .mockRejectedValueOnce(
      new RuntimeClientError(CONNECTOR_REPLY_HTML_PAGE_AS_FILE, 'Attach the HTML page')
    )
    .mockRejectedValueOnce(new Error('staging unavailable'))
    .mockResolvedValueOnce(POSTED)

  await dispatchReply(text, call)

  expect(call.mock.calls[1]?.[1]).toMatchObject({
    args: { upload: { name: '주간-보고서-12월.html' } }
  })
})

it('keeps each HTML page whole when a case-insensitive disk folds their names together', async () => {
  const page = (title: string) =>
    `\`\`\`html\n<!doctype html>\n<html><head><title>${title}</title></head><body>${title}</body></html>\n\`\`\``
  const text = `${page('ΣΟΣ')}\n${page('σοσ')}`
  const uploaded: { name: string; body: string | undefined }[] = []
  const stage = vi.fn(async (files: LocalFile[]) => {
    for (const file of files) {
      const body = /<body>(.*)<\/body>/.exec(await readFile(file.path, 'utf8'))?.[1]
      uploaded.push({ name: file.name, body })
    }
    return ['F1', 'F2']
  })

  await expect(replyWithHtmlPages(text, stage, async (ids) => ids)).resolves.toStrictEqual({
    files: 2,
    sent: ['F1', 'F2']
  })
  expect(uploaded).toStrictEqual([
    { name: 'σος.html', body: 'ΣΟΣ' },
    { name: 'σοσ.html', body: 'σοσ' }
  ])
})
