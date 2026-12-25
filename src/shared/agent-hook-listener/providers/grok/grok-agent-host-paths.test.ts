import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findGrokAgentHostTranscriptBySessionId } from './grok-agent-host-paths'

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
