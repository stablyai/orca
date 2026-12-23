import { afterEach, expect, it, vi } from 'vitest'
import type { AiVaultListResult } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultSessionAt } from '../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { resolveLocalAiVaultScanRoots } from '../discovery/ai-vault-scan-roots'
import { scanAiVaultSessionsInBackground } from '../scan-service/session-scanner-background'
import { invalidateAiVaultSessionListCache, listAiVaultSessions } from './cached-session-list'

vi.mock('../discovery/ai-vault-scan-roots', () => ({ resolveLocalAiVaultScanRoots: vi.fn() }))
vi.mock('../scan-service/session-scanner-background', () => ({
  scanAiVaultSessionsInBackground: vi.fn(),
  clearAiVaultBackgroundRestartCircuit: vi.fn()
}))

afterEach(invalidateAiVaultSessionListCache)

it('keeps only post-deletion WSL rows when an older scan finishes last and the next probe fails', async () => {
  const home = String.raw`\\wsl.localhost\Ubuntu\home\ada`
  const roots = { additionalCodexSessionsDirs: [], wslHomeDirs: [home] }
  vi.mocked(resolveLocalAiVaultScanRoots)
    .mockResolvedValueOnce({ roots, wslConfirmed: true })
    .mockResolvedValueOnce({ roots, wslConfirmed: true })
    .mockResolvedValueOnce({ roots: { ...roots, wslHomeDirs: [] }, wslConfirmed: false })

  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<AiVaultListResult>()
  const empty = { sessions: [], issues: [], scannedAt: '2026-12-01T00:00:00Z' }
  const kept = { ...aiVaultSessionAt('/home/ada/kept'), filePath: `${home}\\kept.jsonl` }
  const deleted = { ...aiVaultSessionAt('/home/ada/deleted'), filePath: `${home}\\deleted.jsonl` }
  vi.mocked(scanAiVaultSessionsInBackground)
    .mockImplementationOnce(() => {
      started.resolve()
      return pending.promise
    })
    .mockResolvedValueOnce({ ...empty, sessions: [kept] })
    .mockResolvedValueOnce(empty)

  const old = listAiVaultSessions()
  await started.promise
  invalidateAiVaultSessionListCache()
  await listAiVaultSessions()
  pending.resolve({ ...empty, sessions: [kept, deleted] })
  await old

  const refreshed = await listAiVaultSessions({ force: true })
  expect(refreshed.sessions.map((row) => row.id)).toEqual(['/home/ada/kept'])
})
