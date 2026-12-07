import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ArchivedWorktreeChatEntry } from '../../shared/archived-worktree-chats/archived-worktree-chat-types'
import {
  getArchivedWorktreeChatsFilePath,
  loadArchivedWorktreeChatsFromDisk,
  saveArchivedWorktreeChatsToDisk
} from './archived-worktree-chats-storage'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('archived-worktree-chats-storage', () => {
  it('returns an empty snapshot when the file does not exist or contains corrupt JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-archived-chats-'))
    tempDirs.push(dir)
    const filePath = getArchivedWorktreeChatsFilePath(dir)

    expect(await loadArchivedWorktreeChatsFromDisk(filePath)).toEqual({
      version: 1,
      entries: []
    })

    await writeFile(filePath, '{corrupted json', 'utf8')
    expect(await loadArchivedWorktreeChatsFromDisk(filePath)).toEqual({
      version: 1,
      entries: []
    })
  })

  it('atomically persists and reloads archived entries across restarts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-archived-chats-'))
    tempDirs.push(dir)
    const filePath = getArchivedWorktreeChatsFilePath(dir)

    const entry: ArchivedWorktreeChatEntry = {
      id: 'local:claude:sess-42',
      repoId: 'repo-alpha',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      agent: 'claude',
      providerSessionId: 'sess-42',
      orcaJournalSessionId: 'orca-42',
      transcriptFilePath: '/tmp/sess-42.jsonl',
      title: 'Implement archive storage',
      originWorktreeName: 'archive-wt',
      originBranch: 'feat/archive',
      originPath: '/repo/archive-wt',
      archivedAt: 1_710_000_000_000,
      lastActivityAt: 1_709_999_000_000
    }

    await saveArchivedWorktreeChatsToDisk(filePath, [entry])
    const reloaded = await loadArchivedWorktreeChatsFromDisk(filePath)

    expect(reloaded.version).toBe(1)
    expect(reloaded.entries).toEqual([entry])
  })
})
