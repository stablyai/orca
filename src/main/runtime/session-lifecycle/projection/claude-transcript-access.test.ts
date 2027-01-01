import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { canReadClaudeTranscript } from './claude-transcript-access'

const dirs: string[] = []
const configDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-transcript-access-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const writeTranscript = (dir: string, sessionId: string): string => {
  const project = join(dir, 'projects', 'ws')
  mkdirSync(project, { recursive: true })
  const path = join(project, `${sessionId}.jsonl`)
  writeFileSync(path, '{}\n')
  return path
}

describe('canReadClaudeTranscript', () => {
  it('reads the known transcript under the target folder', async () => {
    const source = configDir()
    const target = configDir()
    const transcriptPath = writeTranscript(source, 's-1')
    expect(await canReadClaudeTranscript({ id: 's-1', transcriptPath }, target)).toBe(false)
    writeTranscript(target, 's-1')
    expect(await canReadClaudeTranscript({ id: 's-1', transcriptPath }, target)).toBe(true)
  })

  it('looks through every project folder when the transcript path is unknown', async () => {
    const target = configDir()
    expect(await canReadClaudeTranscript({ id: 's-1' }, target)).toBe(false)
    writeTranscript(target, 's-1')
    expect(await canReadClaudeTranscript({ id: 's-1' }, target)).toBe(true)
    expect(await canReadClaudeTranscript({ id: '../ws/s-1' }, target)).toBe(false)
  })

  // Windows has no POSIX read bits, and root reads any file.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses a transcript the target cannot read',
    async () => {
      const target = configDir()
      const transcriptPath = writeTranscript(target, 's-1')
      chmodSync(transcriptPath, 0o000)
      expect(await canReadClaudeTranscript({ id: 's-1', transcriptPath }, target)).toBe(false)
    }
  )
})
