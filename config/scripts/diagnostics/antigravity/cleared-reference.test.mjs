import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { JOURNAL_DOMAIN_SCHEMA_001 } from '../../../../src/main/native-chat/agent-session-journal/database/journal-domain-schema-001'
import { publishReference } from './cleared-reference.mjs'

// A full disk is the one failure a test cannot stage, so only the publishing link fails, once.
const failLink = vi.hoisted(() => ({ next: false }))
vi.mock('node:fs', async (load) => {
  const fs = await load()
  return {
    ...fs,
    linkSync: (...args) => {
      if (failLink.next) {
        failLink.next = false
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
      }
      return fs.linkSync(...args)
    }
  }
})

it('retries a segment whose publish failed after its conversation directory was made', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-reference-'))
  try {
    const file = join(root, 'agent-session-domain.db')
    const db = new DatabaseSync(file)
    try {
      db.exec(JOURNAL_DOMAIN_SCHEMA_001)
      const key = ['a', 'e', 2]
      const messages = [{ role: 'assistant', observedAt: 1, text: 'kept' }]
      failLink.next = true
      expect(() => publishReference(db, file, key, messages)).toThrow('no space left on device')
      const { path } = publishReference(db, file, key, messages)
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        content: 'kept',
        created_at: '1970-01-01T00:00:00.001Z'
      })
      expect(() => publishReference(db, file, key, messages)).toThrow()
    } finally {
      db.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
