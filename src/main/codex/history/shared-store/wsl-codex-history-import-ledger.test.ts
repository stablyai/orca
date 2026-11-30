import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WslCodexHistoryImportLedger } from './wsl-codex-history-import-ledger'

it('keeps handled names when a legacy source is replaced between checkpoints', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-wsl-history-'))
  const legacyPath = join(root, 'import-ledger.json')
  const sourceKey = '/home/guest/history'
  const oldName = 'rollout-2026-06-04T03-02-01-12345678-1111-1111-1111-111111111111.jsonl'
  const newName = 'rollout-2026-06-05T03-02-01-12345678-1111-1111-1111-111111111112.jsonl'
  try {
    await writeFile(
      legacyPath,
      JSON.stringify({
        version: 1,
        sources: {
          [sourceKey]: {
            identity: '5:20',
            handled: [oldName],
            folders: { 'sessions/2026/06/04': { mtimeNs: '10' } }
          }
        }
      })
    )
    const ledger = new WslCodexHistoryImportLedger(root, legacyPath)
    try {
      const { sources } = await ledger.read(sourceKey)
      expect(sources[sourceKey].handled).toEqual([oldName])
      await ledger.write({
        sourceKey,
        source: {
          identity: '5:21',
          handled: [oldName, newName],
          folders: { 'sessions/2026/06/05': { mtimeNs: '11' } }
        },
        handledOffset: 1,
        changedFolders: new Set(['sessions/2026/06/05']),
        resetFolders: true
      })
    } finally {
      ledger.close()
    }
    const reopened = new WslCodexHistoryImportLedger(root, legacyPath)
    try {
      expect((await reopened.read(sourceKey)).sources[sourceKey]).toEqual({
        identity: '5:21',
        handled: [oldName, newName],
        folders: { 'sessions/2026/06/05': { mtimeNs: '11' } }
      })
    } finally {
      reopened.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
