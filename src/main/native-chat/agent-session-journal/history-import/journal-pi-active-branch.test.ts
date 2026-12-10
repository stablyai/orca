import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareLegacyTranscriptImport } from './journal-legacy-import'

it('keeps Pi reasoning separate and in order without losing the entry used for catch-up', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-pi-reasoning-'))
  try {
    // Pi 1.8.0 SessionManager.appendMessage, reduced to the stored fields used by the importer.
    const filePath = join(directory, 'session.jsonl')
    const entries = [
      { type: 'session', version: 3 },
      {
        type: 'message',
        id: '4751f5a6',
        parentId: null,
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Inspect the local changelog.' },
            { type: 'text', text: 'The release is ready.' },
            { type: 'thinking', thinking: 'Confirm that the tests passed.' },
            { type: 'text', text: 'All local checks passed.' }
          ]
        }
      }
    ]
    await writeFile(filePath, entries.map((entry) => JSON.stringify(entry)).join('\n'))
    const result = await prepareLegacyTranscriptImport({
      agent: 'pi',
      sessionId: 'session',
      options: { filePath }
    })
    expect(result).toMatchObject({
      ok: true,
      items: [
        {
          identity: { recordId: '4751f5a6:part:0' },
          body: {
            role: 'reasoning',
            state: 'completed',
            blocks: [{ text: 'Inspect the local changelog.' }]
          }
        },
        {
          identity: { recordId: '4751f5a6:part:1' },
          body: { role: 'assistant', blocks: [{ text: 'The release is ready.' }] }
        },
        {
          identity: { recordId: '4751f5a6:part:2' },
          body: {
            role: 'reasoning',
            state: 'completed',
            blocks: [{ text: 'Confirm that the tests passed.' }]
          }
        },
        {
          identity: { recordId: '4751f5a6' },
          body: { role: 'assistant', blocks: [{ text: 'All local checks passed.' }] }
        }
      ]
    })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
