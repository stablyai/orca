import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { historySourceToken } from '../../ai-vault/listing/ai-vault-history-source'
import { aiVaultSessionListCacheGeneration } from '../../ai-vault/listing/cached-session-list'
import { historySelectionGuard } from './plugin-history-selection-guard'

it('rejects a substituted source and a transcript removed outside Orca without cache invalidation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-history-source-'))
  try {
    const sourcePath = join(dir, 'thread.jsonl')
    const other = join(dir, 'other.jsonl')
    await writeFile(sourcePath, '{}\n')
    await writeFile(other, '{}\n')
    const session = {
      hostId: 'local',
      agent: 'codex',
      sessionId: 'thread',
      workspaceId: null
    } as const
    const selected = {
      revision: 'a'.repeat(64),
      historyToken: historySourceToken(aiVaultSessionListCacheGeneration(), session, sourcePath),
      sourcePath,
      session
    }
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
