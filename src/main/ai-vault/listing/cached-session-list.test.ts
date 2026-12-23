import { afterEach, expect, it, vi } from 'vitest'
import type {
  AiVaultListArgs,
  AiVaultListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultSessionAt } from '../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { resolveLocalAiVaultScanRoots } from '../discovery/ai-vault-scan-roots'
import { scanAiVaultSessionsInBackground } from '../scan-service/session-scanner-background'
import { AI_VAULT_WSL_CARRYOVER_SCOPE_LIMIT } from './ai-vault-wsl-session-carryover'
import { invalidateAiVaultSessionListCache, listAiVaultSessions } from './cached-session-list'

vi.mock('../discovery/ai-vault-scan-roots', () => ({ resolveLocalAiVaultScanRoots: vi.fn() }))
vi.mock('../scan-service/session-scanner-background', () => ({
  scanAiVaultSessionsInBackground: vi.fn(),
  clearAiVaultBackgroundRestartCircuit: vi.fn()
}))

afterEach(invalidateAiVaultSessionListCache)

const home = String.raw`\\wsl.localhost\Ubuntu\home\ada`
const roots = { additionalCodexSessionsDirs: [], wslHomeDirs: [home] }
const confirmed = { roots, wslConfirmed: true }
const unknown = { roots: { ...roots, wslHomeDirs: [] }, wslConfirmed: false }
const empty = { sessions: [], issues: [], scannedAt: '2026-12-01T00:00:00Z' }
const kept = { ...aiVaultSessionAt('/home/ada/kept'), filePath: `${home}\\kept.jsonl` }

async function holdScan(args: AiVaultListArgs) {
  const started = Promise.withResolvers<void>()
  const pending = Promise.withResolvers<AiVaultListResult>()
  vi.mocked(scanAiVaultSessionsInBackground).mockImplementationOnce(() => {
    started.resolve()
    return pending.promise
  })
  const scan = listAiVaultSessions(args)
  await started.promise
  return (result: AiVaultListResult) => {
    pending.resolve(result)
    return scan
  }
}

it('keeps only post-deletion WSL rows when an older scan finishes last and the next probe fails', async () => {
  const deleted = { ...aiVaultSessionAt('/home/ada/deleted'), filePath: `${home}\\deleted.jsonl` }
  vi.mocked(resolveLocalAiVaultScanRoots)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(unknown)
  const finish = await holdScan({})
  invalidateAiVaultSessionListCache()
  vi.mocked(scanAiVaultSessionsInBackground)
    .mockResolvedValueOnce({ ...empty, sessions: [kept] })
    .mockResolvedValueOnce(empty)
  await listAiVaultSessions()
  await finish({ ...empty, sessions: [kept, deleted] })

  const refreshed = await listAiVaultSessions({ force: true })
  expect(refreshed.sessions.map((row) => row.id)).toEqual(['/home/ada/kept'])
})

it('lets a superseded scan read its scope without promoting it ahead of newer scopes', async () => {
  const refresh = (scope: string) => listAiVaultSessions({ scopePaths: [scope], force: true })
  const confirm = (scope: string) => {
    vi.mocked(resolveLocalAiVaultScanRoots).mockResolvedValueOnce(confirmed)
    vi.mocked(scanAiVaultSessionsInBackground).mockResolvedValueOnce({ ...empty, sessions: [kept] })
    return refresh(scope)
  }
  await confirm('/repo-a')
  vi.mocked(resolveLocalAiVaultScanRoots).mockResolvedValueOnce(unknown)
  const finish = await holdScan({ scopePaths: ['/repo-a'], force: true })
  for (let index = 1; index < AI_VAULT_WSL_CARRYOVER_SCOPE_LIMIT; index++) {
    await confirm(`/repo-${index}`)
  }
  const late = await finish(empty)
  expect(late.sessions.map((row) => row.id)).toEqual(['/home/ada/kept'])
  expect(late.issues[0]?.messageCode).toBe('wslSessionsFromLastScan')

  await confirm('/next')
  vi.mocked(resolveLocalAiVaultScanRoots).mockResolvedValueOnce(unknown)
  vi.mocked(scanAiVaultSessionsInBackground).mockResolvedValueOnce(empty)
  expect((await refresh('/repo-a')).sessions).toEqual([])
})
