import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { listClaudeTranscriptFiles } from './transcript-file-discovery'

let directory: string
const originalConfigDir = process.env.CLAUDE_CONFIG_DIR

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-claude-transcript-discovery-'))
})

afterEach(async () => {
  if (originalConfigDir === undefined) {
    delete process.env.CLAUDE_CONFIG_DIR
  } else {
    process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  }
  await rm(directory, { recursive: true, force: true })
})

it('discovers transcripts under CLAUDE_CONFIG_DIR on each call', async () => {
  const projectDir = join(directory, 'config-a', 'projects', 'repo')
  const transcriptsDir = join(directory, 'config-a', 'transcripts')
  await mkdir(projectDir, { recursive: true })
  await mkdir(transcriptsDir, { recursive: true })
  const projectFile = join(projectDir, 'session.jsonl')
  const transcriptFile = join(transcriptsDir, 'legacy.jsonl')
  await writeFile(projectFile, '{}\n')
  await writeFile(transcriptFile, '{}\n')

  process.env.CLAUDE_CONFIG_DIR = join(directory, 'config-a')
  const first = await listClaudeTranscriptFiles([])
  expect(first).toEqual(expect.arrayContaining([projectFile, transcriptFile]))

  const otherProjectDir = join(directory, 'config-b', 'projects')
  await mkdir(otherProjectDir, { recursive: true })
  const otherFile = join(otherProjectDir, 'other.jsonl')
  await writeFile(otherFile, '{}\n')

  process.env.CLAUDE_CONFIG_DIR = join(directory, 'config-b')
  const second = await listClaudeTranscriptFiles([])
  expect(second).toContain(otherFile)
  expect(second).not.toContain(projectFile)
})
