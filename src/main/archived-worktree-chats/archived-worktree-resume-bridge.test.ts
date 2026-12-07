import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { encodeClaudeProjectPath } from '../ai-vault/scanners/claude/claude-project-dir-encoding'
import { prepareArchivedWorktreeChatResume } from './archived-worktree-resume-bridge'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('archived-worktree-resume-bridge', () => {
  it('copies Claude JSONL into the target cwd bucket with rewritten cwd and new sessionId without altering the original', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-resume-bridge-'))
    tempDirs.push(root)
    const projectsDir = join(root, '.claude', 'projects')
    const originPath = join(root, 'wt-deleted')
    const targetPath = join(root, 'wt-new')
    const oldSessionId = 'orig-session-123'
    const newSessionId = 'fork-session-456'

    const originBucket = join(projectsDir, encodeClaudeProjectPath(originPath))
    await mkdir(originBucket, { recursive: true })
    const sourceFile = join(originBucket, `${oldSessionId}.jsonl`)
    const originalLines = [
      JSON.stringify({ type: 'user', sessionId: oldSessionId, cwd: originPath, text: 'hello' }),
      JSON.stringify({ type: 'assistant', sessionId: oldSessionId, cwd: originPath, text: 'world' })
    ].join('\n')
    await writeFile(sourceFile, `${originalLines}\n`, 'utf8')

    const result = await prepareArchivedWorktreeChatResume(
      {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'claude',
        providerSessionId: oldSessionId,
        transcriptFilePath: null,
        originPath,
        targetPath
      },
      {
        claudeProjectsDir: projectsDir,
        generateSessionId: () => newSessionId
      }
    )

    expect(result.strategy).toBe('remapped')
    expect(result.sessionId).toBe(newSessionId)
    expect(result.filePath).toBe(
      join(projectsDir, encodeClaudeProjectPath(targetPath), `${newSessionId}.jsonl`)
    )

    const copiedRaw = await readFile(result.filePath!, 'utf8')
    const copiedRecords = copiedRaw
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { sessionId: string; cwd: string })
    expect(copiedRecords).toEqual([
      expect.objectContaining({ sessionId: newSessionId, cwd: targetPath }),
      expect.objectContaining({ sessionId: newSessionId, cwd: targetPath })
    ])

    // Original archive transcript remains intact.
    expect(await readFile(sourceFile, 'utf8')).toBe(`${originalLines}\n`)
  })

  it('degrades to context-fallback when source transcript is missing or session id contains traversal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-resume-bridge-'))
    tempDirs.push(root)
    const projectsDir = join(root, '.claude', 'projects')

    const missing = await prepareArchivedWorktreeChatResume(
      {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'claude',
        providerSessionId: '../escape',
        transcriptFilePath: null,
        originPath: join(root, 'wt-a'),
        targetPath: join(root, 'wt-b')
      },
      { claudeProjectsDir: projectsDir }
    )
    expect(missing.strategy).toBe('context-fallback')
  })

  it('uses native strategy without copying when agent is not cwd-bucketed or directory matches', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-resume-bridge-'))
    tempDirs.push(root)

    const codexResult = await prepareArchivedWorktreeChatResume({
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      agent: 'codex',
      providerSessionId: 'codex-1',
      transcriptFilePath: '/tmp/rollout.jsonl',
      originPath: join(root, 'wt-a'),
      targetPath: join(root, 'wt-b')
    })
    expect(codexResult).toEqual({
      strategy: 'native',
      sessionId: 'codex-1',
      filePath: '/tmp/rollout.jsonl'
    })
  })
})
