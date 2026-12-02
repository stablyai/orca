import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { createAgentHookConsentService } from './agent-hook-consent-service'
import {
  getCodexTrustGrantLedgerPath,
  readCodexTrustGrantLedgerHome,
  writeCodexTrustGrantLedgerHome,
  type CodexTrustGrantLedgerHome
} from '../../codex/trust/grants/codex-trust-grant-ledger'
import { normalizeCodexTrustProjectPath } from '../../codex/trust/identity/codex-trust-identity'

let root: string
let userData: string
const io = vi.hoisted<{
  ledgerPath: string
  publications: number
  afterHomeRemoval?: (homePath: string) => Promise<void>
}>(() => ({
  ledgerPath: '',
  publications: 0
}))

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => userData, isPackaged: () => false })
}))
vi.mock('../../codex/trust/project-trust/codex-project-trust-worker-spawn', async () => {
  const { inProcessWorker } = await import('../../worker-threads/in-process-worker.test-fixture')
  const { handleCodexProjectTrustRequest } =
    await import('../../codex/trust/project-trust/codex-project-trust-worker-entry')
  return {
    spawnCodexProjectTrustWorker: inProcessWorker<
      Parameters<typeof handleCodexProjectTrustRequest>[0]
    >(async (request) => {
      const result = await handleCodexProjectTrustRequest(request)
      if (request.kind === 'hookRemoval' && request.removal.mode === 'removeSavedHome') {
        await io.afterHomeRemoval?.(request.removal.ownership.candidatePath)
      }
      return result
    }).factory
  }
})
vi.mock('node:fs/promises', async (load) => {
  const real = await load<typeof NodeFsPromises>()
  return {
    ...real,
    async rename(source: string, target: string) {
      await real.rename(source, target)
      if (target === io.ledgerPath) {
        io.publications++
      }
    }
  }
})

const homeGrant: CodexTrustGrantLedgerHome = {
  binary: null,
  entries: { key: { signature: 'sig', trustedHash: 'ledger-count-fixture' } }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-hook-remove-perf-'))
  userData = join(root, 'data')
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('ORCA_USER_DATA_PATH', userData)
  io.ledgerPath = getCodexTrustGrantLedgerPath()
  io.publications = 0
  io.afterHomeRemoval = undefined
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('Codex Remove ledger cost', () => {
  it.each([
    [10, 'none'],
    [100, 'none'],
    [100, 'unrelated'],
    [100, 'same home']
  ])('bounds ledger I/O for %i homes (concurrent grant: %s)', async (size, concurrentGrant) => {
    const savedAccounts = Array.from({ length: size }, (_, index) => {
      const id = `account-${index}`
      const managedHomePath = join(userData, 'codex-accounts', id, 'home')
      mkdirSync(managedHomePath, { recursive: true })
      writeFileSync(join(managedHomePath, '.orca-managed-home'), `${id}\n`)
      return { id, managedHomePath, email: '', createdAt: 0, updatedAt: 0, lastAuthenticatedAt: 0 }
    })
    const unrelated = join(userData, 'unrelated')
    const concurrent = join(userData, 'concurrent')
    mkdirSync(dirname(io.ledgerPath), { recursive: true })
    writeFileSync(
      io.ledgerPath,
      JSON.stringify({
        version: 1,
        homes: Object.fromEntries(
          [...savedAccounts.map(({ managedHomePath }) => managedHomePath), unrelated].map(
            (home) => [normalizeCodexTrustProjectPath(home), homeGrant]
          )
        )
      })
    )
    let settings: Partial<GlobalSettings> = {
      codexManagedAccounts: savedAccounts,
      agentHookConsent: { codex: 'granted' }
    }
    const service = createAgentHookConsentService(
      {
        getSettings: () => settings,
        updateSettings: (updates) => {
          settings = { ...settings, ...updates }
        }
      },
      { shouldHydrateShellPath: false }
    )
    const regrantedHome = savedAccounts[0].managedHomePath
    if (concurrentGrant === 'same home') {
      // Seed a current-format row before measuring an identical re-grant.
      await writeCodexTrustGrantLedgerHome(regrantedHome, homeGrant)
      io.publications = 0
    }
    const parse = vi.spyOn(JSON, 'parse')
    if (concurrentGrant !== 'none') {
      io.afterHomeRemoval = async (homePath) => {
        if (homePath === regrantedHome) {
          const target = concurrentGrant === 'same home' ? regrantedHome : concurrent
          await writeCodexTrustGrantLedgerHome(target, homeGrant)
        }
      }
    }
    const result = await service.decide(['codex'], 'declined')
    const parsedLedgers = parse.mock.calls.filter(
      ([raw]) => typeof raw === 'string' && raw.includes('ledger-count-fixture')
    )
    parse.mockRestore()

    expect(result[0]?.state).not.toBe('error')
    for (const { managedHomePath } of savedAccounts) {
      const keep = concurrentGrant === 'same home' && managedHomePath === regrantedHome
      expect(readCodexTrustGrantLedgerHome(managedHomePath)).toEqual(keep ? homeGrant : null)
    }
    expect(readCodexTrustGrantLedgerHome(unrelated)).toEqual(homeGrant)
    if (concurrentGrant === 'unrelated') {
      expect(readCodexTrustGrantLedgerHome(concurrent)).toEqual(homeGrant)
    }
    // A concurrent grant adds its own parse/write and one parse of the changed generation.
    expect(parsedLedgers.length).toBe(concurrentGrant === 'none' ? 1 : 3)
    expect(io.publications).toBe(concurrentGrant === 'none' ? 1 : 2)
  })
})
