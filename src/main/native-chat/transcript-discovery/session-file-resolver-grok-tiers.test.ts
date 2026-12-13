import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveSessionFilePath } from '../session-file-resolver'
import { grokEncodedCwdDirName } from '../../../shared/agent-hook-listener/providers/grok/grok-session-paths'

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

  it("probes the cwd's session group first, then scans other groups by id", async () => {
    const grokHome = mkdtempSync(join(tmpdir(), 'orca-grok-cwd-'))
    tempDirs.push(grokHome)
    vi.stubEnv('GROK_HOME', grokHome)
    const writeChatHistory = (cwd: string, sessionId: string): string => {
      const sessionDir = join(grokHome, 'sessions', grokEncodedCwdDirName(cwd) ?? '', sessionId)
      mkdirSync(sessionDir, { recursive: true })
      const path = join(sessionDir, 'chat_history.jsonl')
      writeFileSync(path, '{}\n')
      return path
    }
    const inRepoA = writeChatHistory('/repo-a', 'shared-id')
    const inRepoB = writeChatHistory('/repo-b', 'shared-id')
    const onlyInRepoB = writeChatHistory('/repo-b', 'other-group-id')
    const lookup = (sessionId: string, cwd: string): Promise<string | null> =>
      resolveSessionFilePath('grok', sessionId, { cwd, hostOnly: true })

    expect(await lookup('shared-id', '/repo-a')).toBe(inRepoA)
    expect(await lookup('shared-id', '/repo-b')).toBe(inRepoB)
    expect(await lookup('other-group-id', '/repo-a')).toBe(onlyInRepoB)
    expect(await lookup('missing-id', '/repo-a')).toBeNull()
  })
})
