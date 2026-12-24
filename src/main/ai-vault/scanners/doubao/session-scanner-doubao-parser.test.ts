import { expect, it } from 'vitest'
import { createInterface } from 'node:readline'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import {
  consumeDoubaoSessionLine,
  parseDoubaoSessionFile,
  createDoubaoSessionParseState,
  doubaoSessionId,
  finalizeDoubaoSessionParseState
} from './session-scanner-doubao-parser'
import { DOUBAO_EXPORT_FILE, doubaoAgentModeDir } from './session-scanner-doubao-paths'
import { AI_VAULT_AGENT_SOURCES } from '../../discovery/session-scanner-agent-sources'
import { isDiscoverableSessionFile } from '../../discovery/session-file-discovery'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'

const FILE = {
  path: '/tmp/.sessions/38458604753672194/orca-export.jsonl',
  mtimeMs: 1,
  modifiedAt: '2026-12-06T09:47:19.000Z'
}

function parse(lines: string[]) {
  const state = createDoubaoSessionParseState(FILE)
  for (const line of lines) {
    consumeDoubaoSessionLine(state, line)
  }
  return finalizeDoubaoSessionParseState(state, 'darwin')
}

function cliHome(layout: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-doubao-'))
  for (const relative of layout) {
    mkdirSync(join(root, relative), { recursive: true })
  }
  return root
}

it('names a session by its folder, since the export inside is always the same file', () => {
  expect(doubaoSessionId(FILE.path)).toBe('38458604753672194')
})

it('reads the header and each query/response turn into one session', () => {
  const session = parse([
    JSON.stringify({
      orcaExport: 1,
      sessionId: '38458604753672194',
      title: '豆包TUI',
      updatedAt: '2026-12-06T17:47:19+08:00'
    }),
    JSON.stringify({ query: '帮我看下这个报错', response: '是缺少 AGENTS.md。' }),
    JSON.stringify({ query: '那怎么补', response: '已经补好了。' })
  ])

  expect(session?.agent).toBe('doubao')
  expect(session?.sessionId).toBe('38458604753672194')
  expect(session?.title).toBe('豆包TUI')
  expect(session?.messageCount).toBe(4)
  expect(session?.updatedAt).toBe('2026-12-06T09:47:19.000Z')
  expect(session?.filePath).toBe(FILE.path)
})

it('reads a bare `doubao --export` array as well as the exported rows', () => {
  const session = parse([
    JSON.stringify([
      { query: '一', response: '二' },
      { query: '三', response: '四' }
    ])
  ])

  expect(session?.messageCount).toBe(4)
})

it('reads an export array that is pretty-printed across lines', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-doubao-array-'))
  const filePath = join(dir, 'orca-export.jsonl')
  writeFileSync(
    filePath,
    `[
  { "query": "一", "response": "二" },
  { "query": "三", "response": "四" }
]
`
  )

  const session = await parseDoubaoSessionFile({
    path: filePath,
    mtimeMs: 1,
    modifiedAt: '2026-12-06T09:47:19.000Z'
  })

  expect(session?.messageCount).toBe(4)
})

it('drains the sink between the turns of a bare export array', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-doubao-array-drain-'))
  const filePath = join(dir, 'orca-export.jsonl')
  writeFileSync(
    filePath,
    JSON.stringify([
      { query: '一', response: '二' },
      { query: '三', response: '四' },
      { query: '五', response: '六' }
    ])
  )
  let drains = 0
  const messages: TranscriptMessageSink = {
    active: true,
    push: () => undefined,
    drain: async () => {
      drains += 1
    }
  }

  await parseDoubaoSessionFile(
    { path: filePath, mtimeMs: 1, modifiedAt: '2026-12-06T09:47:19.000Z' },
    'darwin',
    messages
  )

  expect(drains).toBe(3)
})

it('falls back to the first question when the export has no title', () => {
  const session = parse([JSON.stringify({ query: '第一个问题是什么？', response: '这就是。' })])

  expect(session?.title).toContain('第一个问题是什么？')
})

it('streams the same turns through readline as the scanner does', async () => {
  const body = [
    JSON.stringify({ orcaExport: 1, title: '导出', updatedAt: '2026-12-06T17:47:19+08:00' }),
    JSON.stringify({ query: '一', response: '二' })
  ].join('\n')
  const state = createDoubaoSessionParseState(FILE)
  const lines = createInterface({ input: Readable.from([body]), crlfDelay: Infinity })
  for await (const line of lines) {
    consumeDoubaoSessionLine(state, line)
  }

  expect(finalizeDoubaoSessionParseState(state, 'darwin')?.messageCount).toBe(2)
})

it('walks the agent_mode root rather than reading account folders up front', () => {
  const home = cliHome(['agent_mode/acct-a/workspace/.sessions'])

  expect(doubaoAgentModeDir(home)).toBe(join(home, 'agent_mode'))
  expect(AI_VAULT_AGENT_SOURCES.doubao?.rootDirs({}, [])).toEqual([doubaoAgentModeDir()])
})

it('accepts only an export inside an account sessions folder', () => {
  const source = AI_VAULT_AGENT_SOURCES.doubao
  if (!source) {
    throw new Error('doubao source missing')
  }
  const root = join('/doubao-home', 'agent_mode')
  const session = join(root, 'acct-a', 'workspace', '.sessions', 'session-a')

  expect(isDiscoverableSessionFile(source, root, join(session, DOUBAO_EXPORT_FILE))).toBe(true)
  expect(
    isDiscoverableSessionFile(source, root, join(root, 'acct-a', 'workspace', DOUBAO_EXPORT_FILE))
  ).toBe(false)
  expect(isDiscoverableSessionFile(source, root, join(session, 'turns.jsonl'))).toBe(false)
})
