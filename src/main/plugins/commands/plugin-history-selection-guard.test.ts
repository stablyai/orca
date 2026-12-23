import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { historySourceToken } from '../../ai-vault/listing/ai-vault-history-source'
import { aiVaultSessionListCacheGeneration } from '../../ai-vault/listing/cached-session-list'
import { historySelectionGuard } from './plugin-history-selection-guard'

function selection(agent: 'kiro' | 'codex', sourcePath: string) {
  const session = { hostId: 'local', agent, sessionId: 'thread', workspaceId: null } as const
  return {
    revision: 'a'.repeat(64),
    historyToken: historySourceToken(aiVaultSessionListCacheGeneration(), session, sourcePath),
    sourcePath,
    session
  }
}

it('allows absent Kiro transcripts but rejects an invalid log or missing metadata', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-history-kiro-'))
  try {
    for (const [metadata, transcript] of [
      ['thread.json', 'thread.jsonl'],
      ['session.json', 'messages.jsonl']
    ] as const) {
      const sourcePath = join(dir, metadata)
      await writeFile(sourcePath, '{}')
      const guard = historySelectionGuard(selection('kiro', sourcePath))
      await guard.verifySource()
      await mkdir(join(dir, transcript))
      await expect(guard.verifySource()).rejects.toThrow(/no longer current/)
      await rm(join(dir, transcript), { recursive: true })
      await rm(sourcePath)
      await expect(guard.verifySource()).rejects.toThrow(/no longer current/)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('rejects a substituted source and a transcript removed outside Orca without cache invalidation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-history-source-'))
  try {
    const sourcePath = join(dir, 'thread.jsonl')
    const other = join(dir, 'other.jsonl')
    await writeFile(sourcePath, '{}\n')
    await writeFile(other, '{}\n')
    const selected = selection('codex', sourcePath)
    const guard = historySelectionGuard(selected)
    await guard.verifySource()
    await expect(
      historySelectionGuard({ ...selected, sourcePath: other }).verifySource()
    ).rejects.toThrow(/no longer current/)
    await rm(sourcePath)
    await expect(guard.verifySource()).rejects.toThrow(/no longer current/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
