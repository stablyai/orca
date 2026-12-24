import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  findGrokAgentHostTranscriptBySessionId,
  getCachedGrokAgentHostTranscriptBySessionId
} from './grok-agent-host-paths'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-grok-agent-host-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('grok-agent-host-paths', () => {
  it('finds Grok 2.0 agent-host transcripts by session ID and caches the hit', async () => {
    const grokHome = makeTempDir()
    const projectsDir = join(grokHome, 'agent-host', 'projects')
    const sessionId = 'd491888e-0acf-4a94-a97e-58bbbe73fdc6'
    const transcriptDir = join(
      projectsDir,
      'Users-yohan-orca-workspaces-orca-ci-run',
      'agent-transcripts',
      sessionId
    )
    mkdirSync(transcriptDir, { recursive: true })
    const transcriptPath = join(transcriptDir, `${sessionId}.jsonl`)
    writeFileSync(
      transcriptPath,
      '{"role":"user","message":{"content":[{"type":"text","text":"hi"}]}}\n'
    )

    expect(await findGrokAgentHostTranscriptBySessionId(projectsDir, sessionId)).toBe(
      transcriptPath
    )
    expect(getCachedGrokAgentHostTranscriptBySessionId(projectsDir, sessionId)).toBe(transcriptPath)
  })

  it.skipIf(process.platform === 'win32')('rejects symlinked transcript files', async () => {
    const grokHome = makeTempDir()
    const projectsDir = join(grokHome, 'agent-host', 'projects')
    const sessionId = '33333333-4444-4555-8666-777777777777'
    const outsideFile = join(grokHome, 'secret.jsonl')
    writeFileSync(outsideFile, '{"role":"user","message":{"content":"secret"}}\n')

    const v2Dir = join(projectsDir, 'Users-yohan-sym', 'agent-transcripts', sessionId)
    mkdirSync(v2Dir, { recursive: true })
    symlinkSync(outsideFile, join(v2Dir, `${sessionId}.jsonl`))
    expect(await findGrokAgentHostTranscriptBySessionId(projectsDir, sessionId)).toBeNull()
  })
})
