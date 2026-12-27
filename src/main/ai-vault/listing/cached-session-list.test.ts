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
