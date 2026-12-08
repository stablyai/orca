import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseAgentSessionFileCached } from '../../parse-cache/session-scanner-parse-cache'
import type { SessionFileCandidate } from '../../session-scanner-types'
import { parseGrokSessionFile } from './session-scanner-grok-parser'

it('retries a refused Grok transcript without caching an empty replacement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-grok-read-error-'))
  const path = join(root, 'summary.json')
  const transcript = join(root, 'chat_history.jsonl')
  try {
    await writeFile(path, JSON.stringify({ info: { id: 'grok-read-error' }, num_chat_messages: 1 }))
    const metadata = await stat(path)
    const candidate: SessionFileCandidate = {
      agent: 'grok',
      codexHome: null,
      file: {
        path,
        mtimeMs: metadata.mtimeMs,
        modifiedAt: metadata.mtime.toISOString(),
        sizeBytes: metadata.size
      }
    }
    await mkdir(transcript)
    await expect(parseAgentSessionFileCached(candidate, process.platform)).rejects.toMatchObject({
      code: 'EISDIR'
    })

    await rm(transcript, { recursive: true })
    await writeFile(
      transcript,
      `${JSON.stringify({ type: 'user', content: 'Recover the original conversation' })}\n`
    )
    expect(await parseAgentSessionFileCached(candidate, process.platform)).toMatchObject({
      previewMessages: [expect.objectContaining({ text: 'Recover the original conversation' })]
    })

    await rm(transcript)
    expect(await parseGrokSessionFile(candidate.file)).toMatchObject({
      sessionId: 'grok-read-error',
      previewMessages: []
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
