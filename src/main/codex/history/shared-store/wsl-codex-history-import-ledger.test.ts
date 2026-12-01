import { mkdir, mkdtemp, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WslCodexHistoryImportLedger } from './wsl-codex-history-import-ledger'
import { importCodexHistory } from '../import/codex-history-import'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'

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
    const ledger = await WslCodexHistoryImportLedger.open(root, legacyPath)
    try {
      const { sources } = await ledger.read(sourceKey)
      expect(sources[sourceKey].handled).toEqual([])
      expect(await ledger.findHandled(sourceKey, [oldName, newName])).toEqual(new Set([oldName]))
      await ledger.write({
        sourceKey,
        source: {
          identity: '5:21',
          handled: [newName],
          folders: { 'sessions/2026/06/05': { mtimeNs: '11' } }
        },
        handledOffset: 0,
        changedFolders: new Set(['sessions/2026/06/05']),
        resetFolders: true
      })
    } finally {
      ledger.close()
    }
    const reopened = await WslCodexHistoryImportLedger.open(root, legacyPath)
    try {
      expect((await reopened.read(sourceKey)).sources[sourceKey]).toEqual({
        identity: '5:21',
        handled: [],
        folders: { 'sessions/2026/06/05': { mtimeNs: '11' } }
      })
      expect(await reopened.findHandled(sourceKey, [oldName, newName])).toEqual(
        new Set([oldName, newName])
      )
    } finally {
      reopened.close()
    }
    await writeFile(join(root, 'import-progress.sqlite'), 'damaged SQLite data')
    const recovered = await WslCodexHistoryImportLedger.open(root, legacyPath)
    try {
      expect(await recovered.read(sourceKey)).toEqual({ version: 1, sources: {}, recovered: true })
    } finally {
      recovered.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it.each([1_000, 10_000])(
  'checks only candidates in changed folders with %i prior handles',
  async (count) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-wsl-history-membership-'))
    const ledgerPath = join(root, 'import-ledger.json')
    const ledgerStorage = await WslCodexHistoryImportLedger.open(root, ledgerPath)
    try {
      const importHome = join(root, 'source')
      const folder = join('sessions', '2026', '06', '04')
      const day = join(importHome, folder)
      const deleted = 'rollout-2026-06-04T03-02-01-12345678-1111-1111-1111-111111111111.jsonl'
      await mkdir(day, { recursive: true })
      await writeFile(join(day, deleted), '{}\n')
      const source = await stat(importHome, { bigint: true })
      const sourceKey = normalizeRuntimePathForComparison(await realpath(importHome))
      await ledgerStorage.read(sourceKey)
      await ledgerStorage.write({
        sourceKey,
        source: {
          identity: `${source.dev}:${source.ino}`,
          handled: [
            deleted,
            ...Array.from({ length: count }, (_, index) => `prior-rollout-${index}`)
          ],
          folders: { [folder]: { mtimeNs: String((await stat(day, { bigint: true })).mtimeNs) } }
        },
        handledOffset: 0,
        changedFolders: new Set([folder]),
        resetFolders: false
      })
      const readCandidates = ledgerStorage.findHandled.bind(ledgerStorage)
      const batches: string[][] = []
      vi.spyOn(ledgerStorage, 'findHandled').mockImplementation((key, names, signal) => {
        const candidates = [...names]
        batches.push(candidates)
        return readCandidates(key, candidates, signal)
      })
      const publish = vi.fn(async (): Promise<never> => {
        throw new Error('The deleted rollout must not be published again')
      })
      const run = () =>
        importCodexHistory({
          importHome,
          ledgerPath,
          ledgerStorage,
          storeHome: join(root, 'store'),
          indexPendingDir: join(root, 'pending'),
          runId: 'fixture',
          isCurrent: () => true,
          waitForLaunches: async () => {},
          publish
        })
      await expect(run()).resolves.toBe(0)
      expect(batches).toEqual([])
      expect((await ledgerStorage.read(sourceKey)).sources[sourceKey].handled).toEqual([])
      await utimes(day, 10, 10)
      await expect(run()).resolves.toBe(0)
      expect(batches).toEqual([[deleted]])
      expect(publish).not.toHaveBeenCalled()
    } finally {
      ledgerStorage.close()
      await rm(root, { recursive: true, force: true })
    }
  }
)
