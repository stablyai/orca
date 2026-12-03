import { expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import type { HandlerContext } from '../dispatch/dispatch'
import { GOOGLE_FILES_COMMAND_SPECS } from '../specs/google-files'
import { GOOGLE_FILES_HANDLERS } from './google-files'

const account = 'work@example.test'
const id = 'file-12345678901234567890'
const file = { id, name: 'Report', mimeType: 'text/plain' }
const listing = { account, files: [file], nextPageToken: 'page2' }
const document = {
  account,
  id,
  title: 'Report',
  link: `https://docs.google.com/document/d/${id}/edit`,
  text: 'First page',
  nextOffset: 16000,
  suggestions: 0,
  comments: [],
  openComments: 0
}

async function run(argv: string[], view: object) {
  const specs = GOOGLE_FILES_COMMAND_SPECS
  const parsed = normalizeCommandPositionals(
    specs,
    parseArgs(
      argv,
      specs.map((spec) => spec.path),
      specs
    )
  )
  let sent: Record<string, unknown> = {}
  const call = vi.fn(async (_method: string, params: Record<string, unknown>) => {
    sent = JSON.parse(JSON.stringify(params))
    return { result: view }
  })
  const lines: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((line: string) => lines.push(line))
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only the supplied fields.
    const context = {
      flags: parsed.flags,
      client: { call },
      json: false,
      cwd: process.cwd()
    } as unknown as HandlerContext
    await GOOGLE_FILES_HANDLERS[parsed.commandPath.join(' ')]!(context)
    return { text: lines.join('\n'), sent }
  } finally {
    log.mockRestore()
  }
}

it.each([
  {
    command: ['drive', 'search'],
    args: ['report', '--in', 'root'],
    view: listing,
    continuation: { query: 'report', in: 'root', pageToken: 'page2' }
  },
  {
    command: ['drive', 'list'],
    args: ['root'],
    view: { ...listing, folder: { id: 'root', name: 'My Drive' } },
    continuation: { folder: 'root', pageToken: 'page2' }
  },
  {
    command: ['drive', 'read'],
    args: [id],
    view: { account, file, source: 'Text', text: 'First page', nextOffset: 16000 },
    continuation: { ref: id, offset: 16000 }
  },
  {
    command: ['docs', 'read'],
    args: [id],
    view: document,
    continuation: { ref: id, offset: 16000 }
  },
  {
    command: ['sheets', 'read'],
    args: [id, '--tab', 'Data'],
    view: {
      account,
      id,
      title: 'Report',
      link: `https://docs.google.com/spreadsheets/d/${id}/edit`,
      tabs: [{ title: 'Data', rows: 100, columns: 2 }],
      range: "'Data'!A1:B100",
      values: [['First page']],
      origin: { row: 1, column: 1 },
      nextRange: 'A2:B100'
    },
    continuation: { ref: id, tab: 'Data', range: 'A2:B100' }
  }
])(
  'keeps the resolved account when following $command output',
  async ({ command, args, view, continuation }) => {
    const first = await run([...command, ...args, '--account', 'Work@Example.Test'], view)
    expect(first.sent.account).toBe('Work@Example.Test')
    const line = first.text.split('\n').at(-1) ?? ''
    // These fixed fixtures use plain words or JSON-quoted arguments, without shell expansions.
    const tokens = line.replace(/^[^:]+: orca /, '').match(/"(?:\\.|[^"\\])*"|\S+/g) ?? []
    const next = await run(
      tokens.map((token) => (token.startsWith('"') ? JSON.parse(token) : token)),
      view
    )
    expect(next.sent.account).toBe(account)
    for (const [key, value] of Object.entries(continuation)) {
      expect(next.sent[key]).toBe(value)
    }
  }
)
