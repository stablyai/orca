import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { claudeHostTranscriptDirs, listClaudeTranscriptFiles } from './transcript-file-discovery'

const tempDirs: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('claudeHostTranscriptDirs', () => {
  it('returns only the default ~/.claude roots when CLAUDE_CONFIG_DIR is unset', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    const defaultHome = join(homedir(), '.claude')
    expect(claudeHostTranscriptDirs()).toEqual([
      join(defaultHome, 'projects'),
      join(defaultHome, 'transcripts')
    ])
  })

  it('prefers an absolute CLAUDE_CONFIG_DIR while retaining default ~/.claude roots', () => {
    const customHome = join(tmpdir(), 'custom-claude-config')
    const defaultHome = join(homedir(), '.claude')
    vi.stubEnv('CLAUDE_CONFIG_DIR', `  ${customHome}  `)
    expect(claudeHostTranscriptDirs()).toEqual([
      join(customHome, 'projects'),
      join(customHome, 'transcripts'),
      join(defaultHome, 'projects'),
      join(defaultHome, 'transcripts')
    ])
  })

  it('ignores relative CLAUDE_CONFIG_DIR overrides', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', 'relative/claude-config')
    const defaultHome = join(homedir(), '.claude')
    expect(claudeHostTranscriptDirs()).toEqual([
      join(defaultHome, 'projects'),
      join(defaultHome, 'transcripts')
    ])
  })
})

describe('listClaudeTranscriptFiles', () => {
  it('discovers transcripts under CLAUDE_CONFIG_DIR even when profileDirs is empty', async () => {
    const customHome = await mkdtemp(join(tmpdir(), 'orca-claude-usage-'))
    tempDirs.push(customHome)
    const projectDir = join(customHome, 'projects', 'repo-a')
    const transcriptsDir = join(customHome, 'transcripts')
    await mkdir(projectDir, { recursive: true })
    await mkdir(transcriptsDir, { recursive: true })
    const projectFile = join(projectDir, 'session-1.jsonl')
    const transcriptFile = join(transcriptsDir, 'session-2.jsonl')
    const ignoredFile = join(projectDir, 'notes.txt')
    await Promise.all([
      writeFile(projectFile, '{}\n', 'utf8'),
      writeFile(transcriptFile, '{}\n', 'utf8'),
      writeFile(ignoredFile, 'ignore', 'utf8')
    ])

    vi.stubEnv('CLAUDE_CONFIG_DIR', customHome)
    const files = await listClaudeTranscriptFiles([])
    expect(files).toContain(projectFile)
    expect(files).toContain(transcriptFile)
    expect(files).not.toContain(ignoredFile)

    const deduped = await listClaudeTranscriptFiles([join(customHome, 'projects')])
    expect(deduped.filter((file) => file === projectFile)).toHaveLength(1)
  })
})
