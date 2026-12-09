import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { parseAgentSessionFileCached } from '../../parse-cache/session-scanner-parse-cache'
import { resetSessionParseCacheForTests } from '../../parse-cache/session-parse-cache-store'

const roots: string[] = []

afterEach(async () => {
  resetSessionParseCacheForTests()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('retries an unreadable transcript instead of caching an empty session, and lists a missing one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-grok-read-error-'))
  roots.push(root)
  const summaryPath = join(root, 'summary.json')
  const transcriptPath = join(root, 'chat_history.jsonl')
  await writeFile(summaryPath, JSON.stringify({ info: { id: 'grok-1', cwd: root } }))
  const candidate = {
    agent: 'grok' as const,
    codexHome: null,
    file: { path: summaryPath, mtimeMs: 1000, modifiedAt: new Date(1000).toISOString() }
  }

  await mkdir(transcriptPath)
  await expect(parseAgentSessionFileCached(candidate, process.platform)).rejects.toMatchObject({
    code: 'EISDIR'
  })

  await rm(transcriptPath, { recursive: true })
  await writeFile(
    transcriptPath,
    `${JSON.stringify({ type: 'user', content: 'Recovered prompt' })}\n`
  )
  const recovered = await parseAgentSessionFileCached(candidate, process.platform)
  expect(recovered?.previewMessages[0]?.text).toBe('Recovered prompt')

  resetSessionParseCacheForTests()
  await rm(transcriptPath)
  const summaryOnly = await parseAgentSessionFileCached(candidate, process.platform)
  expect(summaryOnly).toMatchObject({ sessionId: 'grok-1', messageCount: 0 })
})
