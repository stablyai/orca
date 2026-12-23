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

it('retains confirmed WSL rows across a concurrent refresh of another scope without caching the list', async () => {
  const scope = { scopePaths: ['/repo-a'] }
  vi.mocked(resolveLocalAiVaultScanRoots)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(unknown)
  const finish = await holdScan(scope)
  vi.mocked(scanAiVaultSessionsInBackground)
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(empty)
  await listAiVaultSessions({ scopePaths: ['/repo-b'], force: true })
  await finish({ ...empty, sessions: [kept] })

  const next = await listAiVaultSessions(scope)
  expect(next.sessions.map((row) => row.id)).toEqual(['/home/ada/kept'])
  expect(next.issues[0]?.messageCode).toBe('wslSessionsFromLastScan')
})

it('invalidates other cached lists even when a normal read at another depth confirms first', async () => {
  const other = { scopePaths: ['/other'] }
  vi.mocked(resolveLocalAiVaultScanRoots)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
  vi.mocked(scanAiVaultSessionsInBackground).mockResolvedValueOnce({ ...empty, sessions: [kept] })
  await listAiVaultSessions(other)
  const finish = await holdScan({ force: true, limit: 1 })
  vi.mocked(scanAiVaultSessionsInBackground)
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(empty)
  await listAiVaultSessions({ limit: 2 })
  await finish(empty)

  expect((await listAiVaultSessions(other)).sessions).toEqual([])
})

it('allows a healthy result to populate the cache while a newer reader is preparing', async () => {
  vi.mocked(resolveLocalAiVaultScanRoots)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
  const finish = await holdScan({ limit: 2 })
  vi.mocked(scanAiVaultSessionsInBackground).mockResolvedValueOnce({
    ...empty,
    wslReaderPreparing: true
  })
  await listAiVaultSessions({ limit: 1 })
  await finish({ ...empty, sessions: [kept] })

  const next = await listAiVaultSessions({ limit: 2 })
  expect(next.sessions.map((row) => row.id)).toEqual(['/home/ada/kept'])
})

it('keeps the newer first page and the deeper WSL tail when a shorter scan finishes first', async () => {
  const tail = { ...aiVaultSessionAt('/home/ada/tail'), filePath: `${home}\\tail.jsonl` }
  vi.mocked(resolveLocalAiVaultScanRoots)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(unknown)
  const scope = { scopePaths: ['/home/ada'], scopeOnly: true }
  const finish = await holdScan({ ...scope, limit: 2 })
  vi.mocked(scanAiVaultSessionsInBackground)
    .mockResolvedValueOnce({ ...empty, sessions: [{ ...kept, title: 'latest' }] })
    .mockResolvedValueOnce(empty)
  await listAiVaultSessions({ ...scope, limit: 1 })
  await finish({ ...empty, sessions: [kept, tail] })

  const next = await listAiVaultSessions({ ...scope, limit: 2, force: true })
  expect(next.sessions).toMatchObject([
    { id: '/home/ada/kept', title: 'latest' },
    { id: '/home/ada/tail' }
  ])
})

it.each([1, 50])('does not extend two confirmed scoped rows with a limit of %i', async (limit) => {
  const scope = { scopePaths: ['/home/ada'] }
  const visible = [kept, aiVaultSessionAt('/home/ada/local')]
  const removed = { ...aiVaultSessionAt('/home/ada/removed'), filePath: `${home}\\removed.jsonl` }
  vi.mocked(resolveLocalAiVaultScanRoots)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(unknown)
  const finish = await holdScan({ ...scope, limit: 100 })
  vi.mocked(scanAiVaultSessionsInBackground)
    .mockResolvedValueOnce({ ...empty, sessions: visible })
    .mockResolvedValueOnce(empty)
  await listAiVaultSessions({ ...scope, limit })
  await finish({ ...empty, sessions: [...visible, removed] })

  const next = await listAiVaultSessions({ ...scope, force: true })
  expect(next.sessions.map((row) => row.id)).toEqual(['/home/ada/kept'])
})

it('discards an older WSL tail when a complete page arrives after a newer limited scan', async () => {
  const removed = { ...aiVaultSessionAt('/home/ada/removed'), filePath: `${home}\\removed.jsonl` }
  vi.mocked(resolveLocalAiVaultScanRoots)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(unknown)
  const oldest = await holdScan({ limit: 3 })
  const complete = await holdScan({ limit: 2 })
  vi.mocked(scanAiVaultSessionsInBackground)
    .mockResolvedValueOnce({ ...empty, sessions: [{ ...kept, title: 'latest' }] })
    .mockResolvedValueOnce(empty)
  await listAiVaultSessions({ limit: 1 })
  await oldest({ ...empty, sessions: [kept, removed] })
  await complete({ ...empty, sessions: [kept] })

  const next = await listAiVaultSessions({ force: true })
  expect(next.sessions).toMatchObject([{ id: '/home/ada/kept', title: 'latest' }])
})

it('does not revive WSL rows after a newer scan at another depth confirms an empty scope', async () => {
  vi.mocked(resolveLocalAiVaultScanRoots)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(confirmed)
    .mockResolvedValueOnce(unknown)
  const finish = await holdScan({ limit: 50 })
  vi.mocked(scanAiVaultSessionsInBackground)
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(empty)
  await listAiVaultSessions({ limit: 100 })
  await finish({ ...empty, sessions: [kept] })

  expect((await listAiVaultSessions({ force: true })).sessions).toEqual([])
})

it('lets a superseded scan read its scope without promoting it ahead of newer scopes', async () => {
  const confirm = (scope: string, force = true) => {
    vi.mocked(resolveLocalAiVaultScanRoots).mockResolvedValueOnce(confirmed)
    vi.mocked(scanAiVaultSessionsInBackground).mockResolvedValueOnce({ ...empty, sessions: [kept] })
    return listAiVaultSessions({ scopePaths: [scope], force })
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

  vi.mocked(resolveLocalAiVaultScanRoots).mockResolvedValueOnce(unknown)
  const pending = await holdScan({ scopePaths: ['/repo-a'] })
  await confirm('/next', false)
  expect((await pending(empty)).sessions.map((row) => row.id)).toEqual(['/home/ada/kept'])
  vi.mocked(resolveLocalAiVaultScanRoots).mockResolvedValueOnce(unknown)
  vi.mocked(scanAiVaultSessionsInBackground).mockResolvedValueOnce(empty)
  expect((await listAiVaultSessions({ scopePaths: ['/repo-a'] })).sessions).toEqual([])
})
