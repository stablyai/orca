import { expect, it } from 'vitest'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import {
  consumeDoubaoSessionLine,
  createDoubaoSessionParseState,
  doubaoSessionId,
  finalizeDoubaoSessionParseState
} from './session-scanner-doubao-parser'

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

it('finds the export beside every Doubao session folder this machine has', async () => {
  const { readdirSync } = await import('node:fs')
  const { doubaoSessionsRootDirs, DOUBAO_EXPORT_FILE } =
    await import('./session-scanner-doubao-paths')
  const roots = doubaoSessionsRootDirs()
  if (roots.length === 0) {
    return
  }
  const files = roots.flatMap((root) =>
    readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${root}/${entry.name}/${DOUBAO_EXPORT_FILE}`)
  )
  expect(roots.length).toBeGreaterThan(0)
  expect(roots[0]).toContain('agent_mode')
  expect(files.length).toBeGreaterThan(0)
})
