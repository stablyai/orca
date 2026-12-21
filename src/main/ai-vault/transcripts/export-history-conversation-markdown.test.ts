import { afterEach, expect, it, vi } from 'vitest'
import { aiVaultSessionAt } from '../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import type { AiVaultSession } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import {
  listAiVaultSessions,
  resetAiVaultSessionListCacheForTests
} from '../listing/cached-session-list'
import { exportHistoryConversationMarkdown } from './export-history-conversation-markdown'
import { readCodexGoneRunRolloutFromWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'

vi.mock('../../foreign-sqlite-readers/foreign-sqlite-reader-spawn', () => ({
  readCodexGoneRunRolloutFromWorker: vi.fn()
}))

const home = String.raw`\\wsl.localhost\Ubuntu\home\me`
let running = true
let pages: AiVaultSession[] = []
vi.mock('../discovery/ai-vault-scan-roots', () => ({
  resetAiVaultSessionSourcesForTests() {},
  localAiVaultScanRoots: async () => ({ wslHomeDirs: [home] }),
  resolveLocalAiVaultScanRoots: async () => ({
    roots: { wslHomeDirs: [...(running ? [home] : []), home.replace('Ubuntu', 'Debian')] },
    wslConfirmed: true
  })
}))
vi.mock('../scan-service/session-scanner-background', () => ({
  clearAiVaultBackgroundRestartCircuit() {},
  resetAiVaultScannerBackgroundForTests() {},
  scanAiVaultSessionsInBackground: async () => ({
    sessions: pages.filter((row) => running || !row.filePath.includes('Ubuntu')),
    scannedAt: '',
    issues: []
  })
}))
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (original) => ({
  ...(await original<object>()),
  wslDistroForPath: (path: string) => parseWslUncPath(path)?.distro ?? null
}))
vi.mock('../../native-chat/transcript-discovery/native-chat-open-wake', () => ({
  wakeNativeChatTranscriptDistro: async (distro: string | null) => {
    if (distro === 'Ubuntu') {
      running = true
    }
  }
}))
vi.mock('./session-conversation-markdown', () => ({
  readSessionConversationMarkdown: async (row: AiVaultSession) => row.filePath
}))

afterEach(() => {
  resetAiVaultSessionListCacheForTests()
  vi.useRealTimers()
})

it('refuses an indexed Codex export when the native thread moves during the read', async () => {
  const row = {
    ...aiVaultSessionAt('/repo'),
    agent: 'codex' as const,
    codexHome: '/account',
    filePath: '/account/sessions/thread.jsonl'
  }
  pages = [row]
  vi.mocked(readCodexGoneRunRolloutFromWorker)
    .mockResolvedValueOnce({ status: 'found', suffix: '2026/12/01/first.jsonl' })
    .mockResolvedValueOnce({ status: 'found', suffix: '2026/12/02/next.jsonl' })
  await expect(exportHistoryConversationMarkdown(row)).rejects.toThrow(
    'The full conversation is unavailable.'
  )
})

it('reads the latest page from a fresh scan after waking the exact displayed WSL row', async () => {
  vi.useFakeTimers()
  const id = '01a2120a-2e07-7000-ac8c-1611ab34fa49'
  const page = (day: string, suffix: string): AiVaultSession => {
    const filePath = `${home}\\.codex\\sessions\\rollout-2026-12-${day}T00-00-00-${id}${suffix}.jsonl`
    return {
      ...aiVaultSessionAt('/repo'),
      id: filePath,
      filePath,
      sessionId: id,
      agent: 'codex',
      updatedAt: `2026-12-${day}T00:00:00Z`
    }
  }
  const root = page('01', ''),
    anchor = page('02', '_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb'),
    revert = page('03', '_01a24f34-b902-7b40-8dd4-1b544fa779a2')
  pages = [anchor]
  await listAiVaultSessions({ limit: 1 })
  await vi.advanceTimersByTimeAsync(61_000)
  running = false
  await expect(
    exportHistoryConversationMarkdown({ ...anchor, sessionId: 'wrong' })
  ).rejects.toThrow('unavailable')
  expect(running).toBe(false)
  pages = [root, anchor]
  expect(await exportHistoryConversationMarkdown(anchor)).toBe(anchor.filePath)
  const other = {
    ...revert,
    filePath: revert.filePath.replace('Ubuntu', 'Debian'),
    updatedAt: '2026-12-04T00:00:00Z'
  }
  pages = [other, root, anchor, revert]
  expect(await exportHistoryConversationMarkdown(anchor)).toBe(revert.filePath)
  expect(await exportHistoryConversationMarkdown(root)).toBe(revert.filePath)
  running = false
  expect(await exportHistoryConversationMarkdown(other)).toBe(other.filePath)
  expect(await exportHistoryConversationMarkdown(anchor)).toBe(revert.filePath)
})
