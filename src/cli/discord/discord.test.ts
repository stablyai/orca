// CLI tests for `orca discord read` and `--download` streaming via `/files/discord`.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONNECTOR_DISCORD_READ_FEATURE } from '../../shared/connector-cloud-features'
import type { HandlerContext } from '../dispatch/dispatch'
import { DISCORD_COMMAND_SPECS } from '../specs/discord'
import { DISCORD_HANDLERS } from './discord'

const GUILD_ID = '710000000000000001'
const CHANNEL_ID = '710000000000000002'
const THREAD_ID = '710000000000000009'
const MSG_ID = '710000000000000101'
const OLDER_MSG_ID = '710000000000000099'
const FILE_ID = '710000000000000501'
const THREAD_REF = `discord:${GUILD_ID}:${CHANNEL_ID}:${THREAD_ID}`
const MSG_REF = `${THREAD_REF}:${MSG_ID}`
const OLDER_REF = `${THREAD_REF}:${OLDER_MSG_ID}`

let fileOrigin = ''
let closeServer: (() => Promise<void>) | undefined
let fileHandler: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => {
  res.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(
    JSON.stringify({ error: 'not_found', message: 'That Discord file is no longer available.' })
  )
}
const fileRequests: { auth: string | undefined; range: string | undefined }[] = []

beforeAll(async () => {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/files/discord') {
      fileRequests.push({
        auth: req.headers.authorization,
        range: typeof req.headers.range === 'string' ? req.headers.range : undefined
      })
      fileHandler(req, res)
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
    throw new Error('fake file server has no port')
  }
  fileOrigin = `http://127.0.0.1:${address.port}`
  closeServer = () => new Promise((resolve) => server.close(() => resolve()))
})

afterAll(async () => {
  await closeServer?.()
})

beforeEach(() => {
  fileRequests.length = 0
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function runDiscordRead(flags: Record<string, string>, rpcResult: unknown, cwd = tmpdir()) {
  vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
  const printed: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => printed.push(line))
  const calls: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: chat-app-cli accesses only call and isRemote.
  const client = {
    isRemote: false,
    call: async (_method: string, params: unknown) => {
      calls.push(params)
      return { ok: true, result: rpcResult }
    }
  } as unknown as HandlerContext['client']
  await DISCORD_HANDLERS['discord read']({
    flags: new Map(Object.entries(flags)),
    client,
    cwd,
    json: false
  })
  return { printed: printed.join('\n'), calls }
}

describe('orca discord CLI registration and /files/discord download streaming', () => {
  it('registers only discord read with Slack-matching paging and download flags', () => {
    expect(DISCORD_COMMAND_SPECS.map((s) => s.path.join(' '))).toEqual(['discord read'])
    expect(Object.keys(DISCORD_HANDLERS)).toEqual(['discord read'])
    expect(DISCORD_COMMAND_SPECS[0]?.allowedFlags).toEqual(
      expect.arrayContaining(['ref', 'limit', 'before', 'download', 'out'])
    )
    expect(CONNECTOR_DISCORD_READ_FEATURE).toBe('discord.read')
  })

  it('formats a bounded page of Discord messages, attachments, and --before identically to Slack', async () => {
    const { printed, calls } = await runDiscordRead(
      { ref: THREAD_REF, limit: '20', before: MSG_REF },
      {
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
              url: `https://discord.com/channels/${GUILD_ID}/${THREAD_ID}/${OLDER_MSG_ID}`,
              files: [{ id: FILE_ID, name: 'bug.png', type: 'image/png', size: 1234 }]
            },
            {
              ref: MSG_REF,
              label: 'DeployBot: build green',
              author: 'DeployBot',
              app: true,
              text: 'build green',
              at: 1_700_000_060_000
            }
          ],
          before: OLDER_REF
        }
      }
    )

    expect(calls).toEqual([
      {
        sessionId: 'session-1',
        source: 'discord',
        verb: 'read',
        ref: THREAD_REF,
        args: { limit: 20, before: MSG_REF }
      }
    ])
    expect(printed).toContain(`${THREAD_REF}  #general`)
    expect(printed).toContain('Alex wrote, 2023-11-14T22:13:20.000Z')
    expect(printed).toContain('the app DeployBot posted, 2023-11-14T22:14:20.000Z')
    expect(printed).toContain(
      `[Orca: file ${FILE_ID}: bug.png, image/png, 2 KB; --download ${FILE_ID} saves it]`
    )
    expect(printed).toContain(`Older: --before ${OLDER_REF}`)
  })

  it('streams a file via /files/discord with Bearer ticket and Range resume after a mid-stream cutoff', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'discord-read-dl-'))
    const payload = Buffer.from('first-chunk-bytes::resumed-tail-bytes')
    const splitAt = 17
    let attempt = 0
    fileHandler = (req, res) => {
      attempt += 1
      if (attempt === 1) {
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'cache-control': 'no-store',
          'x-orca-file-size': String(payload.byteLength)
        })
        res.write(payload.subarray(0, splitAt))
        res.end()
        return
      }
      const start = Number(/^bytes=(\d+)-$/.exec(String(req.headers.range))?.[1] ?? Number.NaN)
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'cache-control': 'no-store',
        'x-orca-file-size': String(payload.byteLength),
        'content-range': `bytes ${start}-${payload.byteLength - 1}/${payload.byteLength}`
      })
      res.end(payload.subarray(start))
    }

    try {
      const outPath = join(dir, 'saved-bug.png')
      const { printed, calls } = await runDiscordRead(
        { ref: MSG_REF, download: FILE_ID, out: outPath },
        {
          ok: true,
          result: {
            target: { ref: MSG_REF, label: 'bug.png' },
            download: {
              id: FILE_ID,
              name: 'bug.png',
              type: 'image/png',
              size: payload.byteLength,
              url: `${fileOrigin}/files/discord`,
              ticket: 'payload.hmac-sig'
            }
          }
        },
        dir
      )
      expect(calls).toEqual([
        {
          sessionId: 'session-1',
          source: 'discord',
          verb: 'read',
          ref: MSG_REF,
          args: { download: FILE_ID, stream: true }
        }
      ])
      expect(fileRequests).toEqual([
        { auth: 'Bearer payload.hmac-sig', range: undefined },
        { auth: 'Bearer payload.hmac-sig', range: `bytes=${splitAt}-` }
      ])
      expect(readFileSync(outPath).equals(payload)).toBe(true)
      expect(printed).toBe(`Saved bug.png to ${outPath}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([
    [
      401,
      {
        error: 'download_expired',
        message: 'The link to this file expired; run the same `orca discord read --download` again.'
      },
      'download_expired',
      'orca discord read --download'
    ],
    [
      404,
      { error: 'not_found', message: 'That Discord file is no longer available.' },
      'not_found',
      'no longer available'
    ],
    [
      502,
      { error: 'unavailable', message: "Discord didn't send the file; try again in a moment." },
      'unavailable',
      "Discord didn't send"
    ],
    [502, null, 'unavailable', "Discord didn't send bug.png"],
    [401, null, 'download_expired', 'orca discord read --download']
  ])(
    'surfaces /files/discord HTTP %i errors cleanly and unlinks the target file',
    async (status, body, expectedCode, expectedSnippet) => {
      const dir = mkdtempSync(join(tmpdir(), 'discord-read-err-'))
      const outPath = join(dir, 'partial.png')
      fileHandler = (_req, res) => {
        if (body === null) {
          res.writeHead(status, { 'content-type': 'text/plain', 'cache-control': 'no-store' })
          res.end('Gateway error')
        } else {
          res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
          res.end(JSON.stringify(body))
        }
      }
      try {
        await expect(
          runDiscordRead(
            { ref: MSG_REF, download: FILE_ID, out: outPath },
            {
              ok: true,
              result: {
                target: { ref: MSG_REF, label: 'bug.png' },
                download: {
                  id: FILE_ID,
                  name: 'bug.png',
                  url: `${fileOrigin}/files/discord`,
                  ticket: 'bad.ticket'
                }
              }
            },
            dir
          )
        ).rejects.toMatchObject({
          code: expectedCode,
          message: expect.stringContaining(expectedSnippet)
        })
        expect(existsSync(outPath)).toBe(false)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )

  it("never blames this computer's Orca when Orca Cloud can't download", async () => {
    const flags = { ref: MSG_REF, download: FILE_ID }
    const message = "read isn't available in discord yet."
    await expect(
      runDiscordRead(flags, { ok: false, refusal: 'unsupported', message })
    ).rejects.toMatchObject({ code: 'unsupported', message })
    await expect(
      runDiscordRead(flags, { ok: true, result: { messages: [] } })
    ).rejects.toMatchObject({
      code: 'cloud_lacks_direct_files',
      message: "Orca Cloud didn't send the file; nothing was saved."
    })
  })

  it('refuses cross-app refs and forwarded shells before RPC', async () => {
    await expect(runDiscordRead({ ref: 'slack:T1:C1' }, {})).rejects.toMatchObject({
      code: 'wrong_source',
      message: expect.stringContaining('`orca discord` works only in Discord')
    })
    await expect(runDiscordRead({ ref: 'linear:org:ENG-1' }, {})).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('orca linear')
    })

    vi.stubEnv('ORCA_CLI_CWD', '/remote/proj')
    vi.stubEnv('ORCA_CLI_WSL_DISTRO', '')
    await expect(runDiscordRead({ ref: MSG_REF, download: FILE_ID }, {})).rejects.toMatchObject({
      code: 'invalid_environment',
      message: expect.stringContaining('forwards orca to another machine')
    })
  })
})
