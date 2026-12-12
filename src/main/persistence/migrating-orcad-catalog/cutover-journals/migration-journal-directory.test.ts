import { expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { createMigrationJournalDirectory } from './migration-journal-directory'

it('treats only a missing journal directory as empty and recovers after unreadable ancestry', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-journal-ancestry-'))
  const profile = join(root, 'profile')
  const moved = join(root, 'saved-profile')
  mkdirSync(profile)
  const schema = z.object({ migrationId: z.string() })
  const journals = createMigrationJournalDirectory({
    directoryName: 'journals',
    maxFileBytes: 1024,
    parse: (value) => schema.parse(value),
    unreadable: (detail) => new Error(`Cannot read journals: ${detail}`)
  })
  try {
    expect(journals.list(profile)).toEqual([])
    journals.write(profile, { migrationId: 'fixture' })
    expect(journals.list(profile)).toEqual([{ migrationId: 'fixture' }])
    renameSync(profile, moved)
    writeFileSync(profile, 'An ordinary file now occupies the ancestor path.')
    expect(() => journals.list(profile)).toThrow('Cannot read journals:')
    rmSync(profile)
    renameSync(moved, profile)
    expect(journals.list(profile)).toEqual([{ migrationId: 'fixture' }])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
