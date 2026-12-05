import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeAbandonedCompactionFiles } from './journal-domain-vacuum-files'
import { readPendingSwapManifest } from './journal-domain-vacuum-manifest'
import {
  JOURNAL_PENDING_COMPACT_FILE,
  JOURNAL_PENDING_MANIFEST_FILE,
  journalDomainPendingManifestPath,
  type JournalPendingVacuumSwapManifest
} from './journal-domain-vacuum-paths'

it('reads a complete pending manifest and rejects nonfiles, truncation and oversize', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-journal-vacuum-manifest-'))
  try {
    const dbPath = join(directory, 'agent-session-domain.db')
    const manifestPath = journalDomainPendingManifestPath(dbPath)
    const manifest: JournalPendingVacuumSwapManifest = {
      version: 1,
      compactFile: JOURNAL_PENDING_COMPACT_FILE,
      doneStamp: '2026-12-04T00:00:00.000Z',
      compactSize: 4096,
      beforeBytes: 8192,
      fileRevision: {
        dev: '1',
        ino: '2',
        size: '8192',
        mtimeNs: '3',
        ctimeNs: '4',
        changeCounter: 5
      },
      logicalRevision: {
        maxItemRowId: 1,
        maxRecordRowId: 2,
        maxChatRowId: 3,
        maxEventRowId: 4,
        maxMetaRowId: 5
      }
    }
    await expect(readPendingSwapManifest(dbPath)).resolves.toBeNull()
    mkdirSync(manifestPath)
    await expect(readPendingSwapManifest(dbPath)).resolves.toBeNull()
    rmSync(manifestPath, { recursive: true })

    const contents = JSON.stringify(manifest)
    writeFileSync(manifestPath, contents)
    await expect(readPendingSwapManifest(dbPath)).resolves.toEqual(manifest)

    writeFileSync(manifestPath, contents.slice(0, -1))
    await expect(readPendingSwapManifest(dbPath)).resolves.toBeNull()

    writeFileSync(manifestPath, ' '.repeat(8192) + contents)
    await expect(readPendingSwapManifest(dbPath)).resolves.toBeNull()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('reaps dead owners without touching live or shared pending artifacts', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-journal-vacuum-reap-'))
  try {
    const liveCopy = '.journal-domain-compact-20-30-1.db'
    const deadCopy = '.journal-domain-compact-21-30-1.db'
    const liveManifest = `${JOURNAL_PENDING_MANIFEST_FILE}.20.aaaaaaaa.tmp`
    const deadManifest = `${JOURNAL_PENDING_MANIFEST_FILE}.21.bbbbbbbb.tmp`
    const protectedEntries = [JOURNAL_PENDING_COMPACT_FILE, liveCopy, liveManifest]
    for (const name of [...protectedEntries, deadCopy, `${deadCopy}-wal`, deadManifest]) {
      writeFileSync(join(directory, name), '')
    }

    await removeAbandonedCompactionFiles(directory, (pid) => pid === 21)

    expect(readdirSync(directory).sort()).toEqual(protectedEntries.sort())
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
