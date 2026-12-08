import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveSessionFilePath } from '../session-file-resolver'

const tempDirs: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('Grok session file resolution tiers', () => {
  it('finds Grok 2.0 agent-host transcripts unless a 1.x grokSessionsDir is pinned', async () => {
    const grokHome = mkdtempSync(join(tmpdir(), 'orca-grok-tiers-'))
    tempDirs.push(grokHome)
    const sessionsDir = join(grokHome, 'sessions')
    mkdirSync(sessionsDir, { recursive: true })
    vi.stubEnv('GROK_HOME', grokHome)

    const sessionId = 'd491888e-0acf-4a94-a97e-58bbbe73fdc6'
    const transcriptDir = join(
      grokHome,
      'agent-host',
      'projects',
      'Users-yohan-orca-workspaces-orca-ci-run',
      'agent-transcripts',
      sessionId
    )
    mkdirSync(transcriptDir, { recursive: true })
    const transcriptPath = join(transcriptDir, `${sessionId}.jsonl`)
    writeFileSync(transcriptPath, '{"role":"user","message":{"content":"hi"}}\n')

    expect(
      await resolveSessionFilePath('grok', sessionId, { grokSessionsDir: sessionsDir })
    ).toBeNull()
    expect(await resolveSessionFilePath('grok', sessionId)).toBe(transcriptPath)
    expect(await resolveSessionFilePath('grok', sessionId, { strictErrors: true })).toBe(
      transcriptPath
    )
  })
})
