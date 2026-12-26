// Treat a live Claude writer or an unverifiable inventory as a veto before transcript removal.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { encodeClaudeProjectPath } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { claudeHistoryWriterAbsent } from './claude-history-writer-status'

it('keeps transcripts for active writers and when the CLI inventory cannot be verified', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-claude-writer-'))
  try {
    const workspace = join(home, 'workspace')
    const sessionId = '942cb1cd-12ab-4c72-ada7-7ecb5bdccfa8'
    const transcript = join(
      home,
      'projects',
      encodeClaudeProjectPath(workspace),
      `${sessionId}.jsonl`
    )
    const writeInventory = (stdout: string) =>
      writeFile(join(home, 'agents'), `process.stdout.write(${JSON.stringify(stdout)})\n`)
    const safeToRemove = () =>
      claudeHistoryWriterAbsent(process.execPath, [home], transcript, sessionId)

    await writeInventory(JSON.stringify([{ sessionId, cwd: join(home, 'other'), status: 'idle' }]))
    await expect(safeToRemove()).resolves.toBe(false)
    await writeInventory(JSON.stringify([{ sessionId: 'earlier-session', cwd: workspace }]))
    await expect(safeToRemove()).resolves.toBe(false)
    await writeInventory('inventory unavailable')
    await expect(safeToRemove()).resolves.toBe(false)
    await writeInventory(JSON.stringify([{ sessionId: 'other-session', cwd: join(home, 'other') }]))
    await expect(safeToRemove()).resolves.toBe(true)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
