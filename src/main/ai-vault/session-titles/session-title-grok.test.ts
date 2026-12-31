import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { extractAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import { getAgentRowConversationName } from '#shared/agent-status/presentation/agent-row-conversation-name'
import { resolveTerminalTabTitle } from '#shared/workspace-layout/tab-groups/tab-title-resolution'
import { terminalTabSchema } from '#shared/workspace-session/workspace-session-tab-schemas'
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
  const key = (request: { agent: string; sessionId: string }) =>
    `${request.agent}\0${request.sessionId}`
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
    writeFileSync(
      historyPath,
      `${JSON.stringify({ type: 'user', content: 'Investigate redirect loop on login' })}\n`
    )

    const cache = createTitleCache()
    const initial = await readAiVaultSessionTitlesFromFiles([{ agent: 'grok', sessionId }], {
      cache
    })
    expect(initial.titles).toEqual([
      {
        agent: 'grok',
        sessionId,
        title: 'Investigate redirect loop on login',
        kind: 'fallback'
      }
    ])

    writeFileSync(
      summaryPath,
      JSON.stringify({
        info: { id: sessionId, cwd: '/repo' },
        generated_title: 'Fix OAuth redirect loop'
      })
    )

    const refreshed = await readAiVaultSessionTitlesFromFiles([{ agent: 'grok', sessionId }], {
      cache
    })
    expect(refreshed.titles).toEqual([
      {
        agent: 'grok',
        sessionId,
        title: 'Fix OAuth redirect loop',
        kind: 'named'
      }
    ])

    const viaHistory = await readAiVaultSessionTitlesFromFiles([
      { agent: 'grok', sessionId, transcriptPath: historyPath }
    ])
    expect(viaHistory.titles).toEqual(refreshed.titles)

    const mismatched = await readAiVaultSessionTitlesFromFiles([
      { agent: 'grok', sessionId: 'other-session', transcriptPath: summaryPath }
    ])
    expect(mismatched.titles).toEqual([])
  })

  it('resolves agent-host meta.json title as named and falls back when unnamed', async () => {
    const grokHome = makeTempDir()
    process.env.GROK_HOME = grokHome
    const sessionId = 'grok-v2-session-2222'
    const transcriptDir = join(
      grokHome,
      'agent-host',
      'projects',
      'repo-slug',
      'agent-transcripts',
      sessionId
    )
    const metaDir = join(grokHome, 'agent-host', 'sessions', sessionId)
    mkdirSync(transcriptDir, { recursive: true })
    mkdirSync(metaDir, { recursive: true })

    const transcriptPath = join(transcriptDir, `${sessionId}.jsonl`)
    const metaPath = join(metaDir, 'meta.json')
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({ role: 'user', message: { content: 'Audit queue backpressure' } })}\n`
    )
    writeFileSync(metaPath, JSON.stringify({ sessionId, title: '' }))

    const fallback = await readAiVaultSessionTitlesFromFiles([
      { agent: 'grok', sessionId, transcriptPath }
    ])
    expect(fallback.titles).toEqual([
      {
        agent: 'grok',
        sessionId,
        title: 'Audit queue backpressure',
        kind: 'fallback'
      }
    ])

    writeFileSync(metaPath, JSON.stringify({ sessionId, title: 'Queue backpressure audit' }))

    const namedById = await readAiVaultSessionTitlesFromFiles([{ agent: 'grok', sessionId }])
    expect(namedById.titles).toEqual([
      {
        agent: 'grok',
        sessionId,
        title: 'Queue backpressure audit',
        kind: 'named'
      }
    ])
  })

  it('handles POSIX, Windows, and WSL UNC paths safely', () => {
    expect(grokSummaryPathForPath('/Users/dev/.grok/sessions/%2Frepo/s1/chat_history.jsonl')).toBe(
      '/Users/dev/.grok/sessions/%2Frepo/s1/summary.json'
    )
    expect(
      grokSummaryPathForPath('C:\\Users\\dev\\.grok\\sessions\\repo\\s1\\chat_history.jsonl')
    ).toBe('C:\\Users\\dev\\.grok\\sessions\\repo\\s1\\summary.json')
    expect(
      grokSummaryPathForPath(
        '\\\\wsl$\\Ubuntu\\home\\dev\\.grok\\sessions\\repo\\s1\\chat_history.jsonl'
      )
    ).toBe('\\\\wsl$\\Ubuntu\\home\\dev\\.grok\\sessions\\repo\\s1\\summary.json')
    const misplacedSummary = '/Users/dev/.grok/agent-host/projects/p/summary.json'
    expect(grokSummaryPathForPath(misplacedSummary)).toBeNull()

    expect(isGrokAgentHostMetaPath('/Users/dev/.grok/agent-host/sessions/s1/meta.json')).toBe(true)
    expect(
      isGrokAgentHostMetaPath('C:\\Users\\dev\\.grok\\agent-host-daemon\\sessions\\s1\\meta.json')
    ).toBe(true)
    expect(
      isGrokAgentHostMetaPath(
        '\\\\wsl$\\Ubuntu\\home\\dev\\.grok\\agent-host\\sessions\\s1\\meta.json'
      )
    ).toBe(true)
    expect(isGrokAgentHostMetaPath('/Users/dev/.grok/agent-host/sessions/../meta.json')).toBe(false)
  })

  it('round-trips grok aiVaultTitle through contracts and keeps shared title precedence', () => {
    const grokTitle = {
      agent: 'grok' as const,
      sessionId: 'grok-session-3333',
      title: 'Fix OAuth redirect loop',
      kind: 'named' as const
    }

    expect(parseAiVaultSessionTitlesResult({ titles: [grokTitle] })).toEqual({
      titles: [grokTitle]
    })
    expect(
      extractAgentProviderSession('grok', {
        sessionId: grokTitle.sessionId,
        transcriptPath: '/tmp/chat_history.jsonl'
      })
    ).toEqual({
      key: 'session_id',
      id: grokTitle.sessionId,
      transcriptPath: '/tmp/chat_history.jsonl'
    })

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

    expect(resolveTerminalTabTitle(parsedTab, true)).toBe('Fix OAuth redirect loop')
    expect(
      getAgentRowConversationName(parsedTab, 'grok', true, 'Grok', grokTitle.sessionId)
    ).toBe('Fix OAuth redirect loop')

    const customTab = { ...parsedTab, customTitle: 'My custom name' }
    expect(resolveTerminalTabTitle(customTab, true)).toBe('My custom name')
    expect(
      getAgentRowConversationName(customTab, 'grok', true, 'Grok', grokTitle.sessionId)
    ).toBe('My custom name')
  })
})
