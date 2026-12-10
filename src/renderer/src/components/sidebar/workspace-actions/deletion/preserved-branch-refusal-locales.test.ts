// Slot contract: a batchRow that breaks <branch/>/<reason/> silently falls back to English. Target
// locales may omit the key entirely (config/i18n-translation-source.md), but a shipped one must parse.
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseBatchRowTemplate } from './preserved-branch-failure-rows'

const LOCALES_DIR = new URL('../../../../i18n/locales/', import.meta.url)

function batchRow(file: string): unknown {
  const catalog: { workspaceDeletion?: { branchRefusal?: { batchRow?: unknown } } } = JSON.parse(
    readFileSync(new URL(file, LOCALES_DIR), 'utf8')
  )
  return catalog.workspaceDeletion?.branchRefusal?.batchRow
}

describe('workspaceDeletion.branchRefusal.batchRow', () => {
  it('en keeps exactly one bare <branch/> and <reason/>', () => {
    const row = batchRow('en.json')
    expect(typeof row).toBe('string')
    expect(parseBatchRowTemplate(String(row))).not.toBeNull()
  })

  it.each(readdirSync(LOCALES_DIR).filter((file) => file.endsWith('.json') && file !== 'en.json'))(
    '%s keeps the slot contract when it ships batchRow',
    (file) => {
      const row = batchRow(file)
      if (typeof row === 'string') {
        expect(parseBatchRowTemplate(row)).not.toBeNull()
      }
    }
  )
})
