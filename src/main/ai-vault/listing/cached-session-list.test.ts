import { afterEach, expect, it, vi } from 'vitest'
import type {
  AiVaultListArgs,
  AiVaultListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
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

const A = { scopePaths: ['/a'] }

/** Starts a scan whose running-distro list is confirmed or unknown; finish it with its WSL rows. */
async function startScan(args: AiVaultListArgs, wslConfirmed: boolean) {
  const started = Promise.withResolvers<void>()
  const scanned = Promise.withResolvers<AiVaultListResult>()
  vi.mocked(resolveLocalAiVaultScanRoots).mockResolvedValueOnce({
    roots: { additionalCodexSessionsDirs: [], wslHomeDirs: [] },
    wslConfirmed
  })
  vi.mocked(scanAiVaultSessionsInBackground).mockImplementationOnce(() => {
    started.resolve()
    return scanned.promise
  })
  const listed = listAiVaultSessions({ ...args, force: true })
  await started.promise
  return async (...names: string[]) => {
    const sessions = names.map((name) => ({
      ...aiVaultSessionAt(name),
      filePath: `\\\\wsl.localhost\\Ubuntu\\home\\ada\\${name}.jsonl`
    }))
    scanned.resolve({ sessions, issues: [], scannedAt: '2026-12-01T00:00:00Z' })
    return (await listed).sessions.map((session) => session.id)
  }
}
const confirm = async (args: AiVaultListArgs, ...names: string[]) =>
  (await startScan(args, true))(...names)
/** What a scan that finds nothing, without knowing which distros run, still shows. */
const remembered = async (args: AiVaultListArgs) => (await startScan(args, false))()

it('never remembers a deleted session from a scan that began before the deletion', async () => {
  await confirm(A, 'deleted')
  const finishLate = await startScan(A, true)
  invalidateAiVaultSessionListCache()
  await expect(finishLate('deleted')).resolves.toEqual(['deleted'])
  await expect(remembered(A)).resolves.toEqual([])

  const finishLateAgain = await startScan(A, true)
  invalidateAiVaultSessionListCache()
  await confirm(A, 'kept')
  await finishLateAgain('kept', 'deleted')
  await expect(remembered(A)).resolves.toEqual(['kept'])
})

it.each([[['newer']], [[]]])(
  'keeps what a newer scan at another limit confirmed (%j) when an older one finishes last',
  async (newer) => {
    const finishLate = await startScan({ ...A, limit: 10 }, true)
    await confirm({ ...A, limit: 20 }, ...newer)
    await finishLate('older')
    await expect(remembered({ ...A, limit: 20 })).resolves.toEqual(newer)
  }
)

it('still remembers and shows a scope’s rows when another scope refreshed meanwhile', async () => {
  const finishConfirmed = await startScan(A, true)
  await confirm({ scopePaths: ['/b'] }, 'b')
  await finishConfirmed('a')
  const finishUnknown = await startScan(A, false)
  await confirm({ scopePaths: ['/b'] }, 'b')
  await expect(finishUnknown()).resolves.toEqual(['a'])
})

it('keeps the scopes scanned last, not the ones whose scans finished last', async () => {
  await confirm(A, 'a')
  const finishLate = await startScan(A, false)
  for (const scope of ['b', 'c', 'd']) {
    await confirm({ scopePaths: [`/${scope}`] }, scope)
  }
  await finishLate()
  await confirm({ scopePaths: ['/e'] }, 'e')
  await expect(remembered({ scopePaths: ['/b'] })).resolves.toEqual(['b'])
  await expect(remembered(A)).resolves.toEqual([])
})

it('keeps a scope used since a confirmed scan of it began, though that scan finishes late', async () => {
  await confirm(A, 'a')
  const finishLate = await startScan({ ...A, limit: 10 }, true)
  await confirm({ scopePaths: ['/b'] }, 'b')
  await remembered({ ...A, limit: 20 })
  for (const scope of ['c', 'd']) {
    await confirm({ scopePaths: [`/${scope}`] }, scope)
  }
  await finishLate('a')
  await confirm({ scopePaths: ['/e'] }, 'e')
  await expect(remembered(A)).resolves.toEqual(['a'])
})
