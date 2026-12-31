import { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { terminalTabSchema } from '#shared/workspace-session/workspace-session-tab-schemas'
import {
  getSessionParseCacheEntry,
  sessionParseCacheKey
} from '../parse-cache/session-parse-cache-store'
import {
  grokSummaryPathForPath,
  isGrokAgentHostMetaPath
} from '../scanners/grok/session-scanner-grok-title'
import {
  readAiVaultSessionTitlesFromFiles,
  type AiVaultSessionTitleCache,
  type CachedAiVaultSessionTitle
} from './session-title-file-reader'
import { parseAiVaultSessionTitlesResult } from './session-title-result-validation'

const tempDirs: string[] = []
const originalGrokHome = process.env.GROK_HOME

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-grok-title-'))
  tempDirs.push(dir)
  return dir
}

function createTitleCache(): AiVaultSessionTitleCache {
  const entries = new Map<string, CachedAiVaultSessionTitle>()
  const key = (req: { agent: string; sessionId: string }) => `${req.agent}\0${req.sessionId}`
  return {
    get: (request) => entries.get(key(request)) ?? null,
    set: (title) => {
      entries.set(key(title), title)
    }
  }
}

afterEach(() => {
  if (originalGrokHome === undefined) {
    delete process.env.GROK_HOME
  } else {
    process.env.GROK_HOME = originalGrokHome
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('grok session title resolution', () => {
  it('resolves generated_title as named and upgrades cached fallback on refresh', async () => {
    const grokHome = makeTempDir()
    process.env.GROK_HOME = grokHome
    const sessionId = 'grok-session-1111'
    const sessionDir = join(grokHome, 'sessions', '%2Frepo', sessionId)
    mkdirSync(sessionDir, { recursive: true })
    const summaryPath = join(sessionDir, 'summary.json')
    const historyPath = join(sessionDir, 'chat_history.jsonl')

    writeFileSync(summaryPath, JSON.stringify({ info: { id: sessionId, cwd: '/repo' } }))
    const userLine = JSON.stringify({ type: 'user', content: 'Investigate redirect loop' })
    writeFileSync(historyPath, `${userLine}\n`)

    const cache = createTitleCache()
    const idRequest = [{ agent: 'grok' as const, sessionId }]
    const initial = await readAiVaultSessionTitlesFromFiles(idRequest, { cache })
    expect(initial.titles).toEqual([
      { agent: 'grok', sessionId, title: 'Investigate redirect loop', kind: 'fallback' }
    ])

    const updatedSummary = {
      info: { id: sessionId, cwd: '/repo' },
      generated_title: 'Fix OAuth redirect loop'
    }
    writeFileSync(summaryPath, JSON.stringify(updatedSummary))

    const refreshed = await readAiVaultSessionTitlesFromFiles(idRequest, { cache })
    const expectedNamed = [
      { agent: 'grok', sessionId, title: 'Fix OAuth redirect loop', kind: 'named' }
    ]
    expect(refreshed.titles).toEqual(expectedNamed)

    const historyRequest = [{ agent: 'grok' as const, sessionId, transcriptPath: historyPath }]
    const viaHistory = await readAiVaultSessionTitlesFromFiles(historyRequest)
    expect(viaHistory.titles).toEqual(expectedNamed)

    const otherReq = [{ agent: 'grok' as const, sessionId: 'other', transcriptPath: summaryPath }]
    const mismatched = await readAiVaultSessionTitlesFromFiles(otherReq)
    expect(mismatched.titles).toEqual([])
  })

  it('preserves agent-host sidecar cache key and cached named title on meta error', async () => {
    const grokHome = makeTempDir()
    process.env.GROK_HOME = grokHome
    const sessionId = 'grok-v2-session-2222'
    const projectsRoot = join(grokHome, 'agent-host', 'projects', 'repo-slug')
    const transcriptDir = join(projectsRoot, 'agent-transcripts', sessionId)
    const metaDir = join(grokHome, 'agent-host', 'sessions', sessionId)
    mkdirSync(transcriptDir, { recursive: true })
    mkdirSync(metaDir, { recursive: true })

    const transcriptPath = join(transcriptDir, `${sessionId}.jsonl`)
    const metaPath = join(metaDir, 'meta.json')
    const promptLine = JSON.stringify({
      role: 'user',
      message: { content: 'Audit queue backpressure' }
    })
    writeFileSync(transcriptPath, `${promptLine}\n`)
    writeFileSync(metaPath, JSON.stringify({ sessionId, title: '' }))
    const metaStat = lstatSync(metaPath)

    const cache = createTitleCache()
    const pathRequest = [{ agent: 'grok' as const, sessionId, transcriptPath }]
    const fallback = await readAiVaultSessionTitlesFromFiles(pathRequest, { cache })
    expect(fallback.titles).toEqual([
      { agent: 'grok', sessionId, title: 'Audit queue backpressure', kind: 'fallback' }
    ])

    const cachedEntry = getSessionParseCacheEntry(sessionParseCacheKey('grok', transcriptPath))
    expect(cachedEntry?.sidecar).toEqual({
      path: metaPath,
      mtimeMs: metaStat.mtimeMs,
      sizeBytes: metaStat.size
    })

    writeFileSync(metaPath, JSON.stringify({ sessionId, title: 'Queue backpressure audit' }))
    const named = await readAiVaultSessionTitlesFromFiles(pathRequest, { cache })
    expect(named.titles).toEqual([
      { agent: 'grok', sessionId, title: 'Queue backpressure audit', kind: 'named' }
    ])

    // Transient corrupt/partial meta.json must preserve the cached named title instead of downgrading.
    writeFileSync(metaPath, '{invalid-json')
    const duringError = await readAiVaultSessionTitlesFromFiles(pathRequest, { cache })
    expect(duringError.titles).toEqual(named.titles)
  })

  it('handles POSIX, Windows, and WSL UNC paths safely', () => {
    const posixChat = '/Users/dev/.grok/sessions/%2Frepo/s1/chat_history.jsonl'
    const posixSummary = '/Users/dev/.grok/sessions/%2Frepo/s1/summary.json'
    expect(grokSummaryPathForPath(posixChat)).toBe(posixSummary)

    const winChat = 'C:\\Users\\dev\\.grok\\sessions\\repo\\s1\\chat_history.jsonl'
    const winSummary = 'C:\\Users\\dev\\.grok\\sessions\\repo\\s1\\summary.json'
    expect(grokSummaryPathForPath(winChat)).toBe(winSummary)

    const wslChat = '\\\\wsl$\\Ubuntu\\home\\dev\\.grok\\sessions\\repo\\s1\\chat_history.jsonl'
    const wslSummary = '\\\\wsl$\\Ubuntu\\home\\dev\\.grok\\sessions\\repo\\s1\\summary.json'
    expect(grokSummaryPathForPath(wslChat)).toBe(wslSummary)

    const misplaced = '/Users/dev/.grok/agent-host/projects/p/summary.json'
    expect(grokSummaryPathForPath(misplaced)).toBeNull()

    expect(isGrokAgentHostMetaPath('/Users/dev/.grok/agent-host/sessions/s1/meta.json')).toBe(true)
    const winMeta = 'C:\\Users\\dev\\.grok\\agent-host-daemon\\sessions\\s1\\meta.json'
    expect(isGrokAgentHostMetaPath(winMeta)).toBe(true)
    const wslMeta = '\\\\wsl$\\Ubuntu\\home\\dev\\.grok\\agent-host\\sessions\\s1\\meta.json'
    expect(isGrokAgentHostMetaPath(wslMeta)).toBe(true)
    const traversal = '/Users/dev/.grok/agent-host/sessions/../meta.json'
    expect(isGrokAgentHostMetaPath(traversal)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('rejects symlinked summary.json files', async () => {
    const dir = makeTempDir()
    const outside = join(dir, 'outside.json')
    const sessionId = 'grok-sym-1'
    const sessionDir = join(dir, 'sessions', '%2Frepo', sessionId)
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(outside, JSON.stringify({ info: { id: sessionId }, generated_title: 'Secret' }))
    const summaryPath = join(sessionDir, 'summary.json')
    symlinkSync(outside, summaryPath)

    const req = [{ agent: 'grok' as const, sessionId, transcriptPath: summaryPath }]
    const result = await readAiVaultSessionTitlesFromFiles(req)
    expect(result.titles).toEqual([])
  })

  it('round-trips grok aiVaultTitle through wire validation and tab persistence schema', () => {
    const grokTitle = {
      agent: 'grok' as const,
      sessionId: 'grok-session-3333',
      title: 'Fix OAuth redirect loop',
      kind: 'named' as const
    }

    const validated = parseAiVaultSessionTitlesResult({ titles: [grokTitle] })
    expect(validated).toEqual({ titles: [grokTitle] })

    const parsedTab = terminalTabSchema.parse({
      id: 'tab-1',
      ptyId: null,
      worktreeId: 'wt-1',
      title: 'Grok',
      defaultTitle: 'Terminal 1',
      generatedTitle: 'First prompt fallback',
      aiVaultTitle: grokTitle,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    })
    expect(parsedTab.aiVaultTitle).toEqual(grokTitle)
  })
})
