import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { JournalFindPage } from '../../../agent-session-journal/journal-domain-find'
import { findInStructuredAgentSession } from './structured-agent-session-find'

const { resolveFile } = vi.hoisted(() => ({ resolveFile: vi.fn() }))
vi.mock('../../../session-file-resolver', () => ({ resolveSessionFilePath: resolveFile }))

it('does not use a source byte offset as the identity of an imported journal item', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-find-legacy-'))
  const file = join(directory, 'session.jsonl')
  const row = JSON.stringify({ type: 'user', message: { role: 'user', content: 'Same café' } })
  const prefix = `${row}\r\n\r\n`
  const providerHandle = { kind: 'claude' as const, sessionId: 'source', leafUuid: null }
  const reads = {
    cursor: async () => ({ epoch: 'epoch', sequence: 2 }),
    findPage: async (): Promise<JournalFindPage> => ({
      kind: 'find-page',
      nextOrdinal: null,
      floor: 0,
      documents: [
        { entryId: 'legacy:claude:source:%230', sequence: 1, sequenceIndex: 0, count: 1 },
        { entryId: 'legacy:claude:source:%231', sequence: 2, sequenceIndex: 0, count: 1 }
      ]
    }),
    canonicalItemId: async (id: string) => id,
    historyOrigin: async () => ({
      providerHandle,
      raw: { version: 1, kind: 'legacy_import', providerHandle, importedAt: 1 }
    })
  }
  try {
    await writeFile(file, `${prefix}${row}\n`)
    resolveFile.mockResolvedValue(file)
    const result = await findInStructuredAgentSession(reads, 'adopted-session', {
      query: 'same text',
      sourceSessionId: 'source',
      messageAnchor: Buffer.byteLength(prefix)
    })
    expect(result).toEqual({ totalMatches: 2, activeIndex: -1, navigation: [], match: null })
  } finally {
    resolveFile.mockReset()
    await rm(directory, { recursive: true, force: true })
  }
})
