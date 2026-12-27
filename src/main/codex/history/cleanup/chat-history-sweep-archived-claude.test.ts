import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveLocalAiVaultScanRoots } from '../../../ai-vault/discovery/ai-vault-scan-roots'
import { resetAiVaultSessionListCacheForTests } from '../../../ai-vault/listing/cached-session-list'
import {
  isolatedScanRoots,
  writeJsonlFile
} from '../../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { createHostChatHistorySessionLister } from './codex-archived-rollout-discovery'

vi.mock('../../../ai-vault/discovery/ai-vault-scan-roots', () => ({
  resolveLocalAiVaultScanRoots: vi.fn(),
  resetAiVaultSessionSourcesForTests: vi.fn()
}))
// The real scanner, without its separate service process.
vi.mock('../../../ai-vault/scan-service/session-scanner-background', async () => {
  const { scanAiVaultSessions } = await import('../../../ai-vault/session-scanner')
  return {
    scanAiVaultSessionsInBackground: scanAiVaultSessions,
    clearAiVaultBackgroundRestartCircuit: vi.fn(),
    resetAiVaultScannerBackgroundForTests: vi.fn()
  }
})

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-sweep-archived-claude-'))
})
afterEach(async () => {
  resetAiVaultSessionListCacheForTests()
  await rm(root, { recursive: true, force: true })
})

it('lists Claude-archived transcripts of a deleted workspace for the history sweep', async () => {
  const roots = { ...isolatedScanRoots(root), claudeProfileProjectsDirs: [] }
  vi.mocked(resolveLocalAiVaultScanRoots).mockResolvedValue({
    roots: { ...roots, additionalCodexSessionsDirs: [], wslHomeDirs: [] },
    wslConfirmed: true
  })
  const cwd = join(root, 'deleted-workspace')
  const bucket = join(roots.claudeProjectsDir, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  const sessionId = 'd3129807-c843-41ad-8c05-bcf22267da66'
  const transcript = join(bucket, `${sessionId}.jsonl`)
  await writeJsonlFile(transcript, [
    {
      type: 'user',
      sessionId,
      cwd,
      timestamp: '2026-01-01T00:00:00.000Z',
      message: { role: 'user', content: 'A real prompt' }
    }
  ])
  await mkdir(join(bucket, sessionId))
  await writeFile(
    join(bucket, sessionId, 'archived.json'),
    JSON.stringify({ archived: true, at: '2026-01-01T01:00:00.000Z', by: 'sdk' })
  )

  const listSessions = createHostChatHistorySessionLister(
    async () => ({ homes: [], protectedRoots: [] }),
    Date.parse('2026-02-01T00:00:00.000Z')
  )

  const listed = await listSessions([cwd])
  expect(listed.map((session) => session.filePath)).toEqual([transcript])
})
