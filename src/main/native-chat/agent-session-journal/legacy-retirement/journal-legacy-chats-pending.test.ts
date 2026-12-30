import { afterEach, describe, expect, it } from 'vitest'
import {
  JOURNAL_LEGACY_SOURCE_RECEIPT_VERSION,
  type JournalLegacySourceReceipt
} from '../database/journal-legacy-source-receipt'
import { journalLegacySourcePending } from './journal-legacy-chats-pending'

const copied: JournalLegacySourceReceipt = {
  ...JOURNAL_LEGACY_SOURCE_RECEIPT_VERSION,
  disposition: 'copied-source',
  main: { dev: '1', ino: '2', size: '4096', mtimeNs: '5', ctimeNs: '6' },
  wal: { kind: 'empty' }
}
const written: JournalLegacySourceReceipt = {
  ...copied,
  wal: { kind: 'nonempty', size: '8192', ino: '3', mtimeNs: '7' }
}

describe('journalLegacySourcePending', () => {
  it('is settled once every chat in the original as it is now was absorbed', () => {
    expect(
      journalLegacySourcePending({ kept: true, receipt: JSON.stringify(copied) }, copied)
    ).toBe(false)
  })

  it('is settled when no original remains', () => {
    const none: JournalLegacySourceReceipt = {
      ...JOURNAL_LEGACY_SOURCE_RECEIPT_VERSION,
      disposition: 'no-source-at-initialization'
    }
    expect(journalLegacySourcePending({ kept: false, receipt: null }, none)).toBe(false)
  })

  it.each([
    {
      name: 'an older Orca wrote it after the last absorb',
      saved: { kept: true, receipt: JSON.stringify(copied) },
      current: written
    },
    {
      name: 'a failed pass never saved its receipt',
      saved: { kept: false, receipt: JSON.stringify(copied) },
      current: copied
    },
    { name: 'no pass absorbed it yet', saved: { kept: true, receipt: null }, current: copied },
    {
      name: 'its identity cannot be certified',
      saved: { kept: true, receipt: JSON.stringify(copied) },
      current: { ...JOURNAL_LEGACY_SOURCE_RECEIPT_VERSION, disposition: 'uncertifiable' as const }
    }
  ])('is pending when $name', ({ saved, current }) => {
    expect(journalLegacySourcePending(saved, current)).toBe(true)
  })
})

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) {
    await close()
  }
})
