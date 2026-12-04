import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyAgentStatusHooksEnabled } from './managed-agent-hook-controls'
import {
  getCodexTrustGrantLedgerPath,
  readCodexTrustGrantLedgerHome,
  writeCodexTrustGrantLedgerHome,
  type CodexTrustGrantLedgerHome
} from '../../codex/trust/grants/codex-trust-grant-ledger'
import { normalizeCodexTrustProjectPath } from '../../codex/trust/identity/codex-trust-identity'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'

let root: string
let userData: string
const io = vi.hoisted<{
  ledgerPath: string
  publications: number
  afterHomeRemoval?: (homePath: string) => Promise<void>
  afterHomeCheck?: () => void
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
      if (request.kind === 'hookRemoval' && request.removal.mode === 'checkSavedHome') {
        io.afterHomeCheck?.()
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
  io.afterHomeCheck = undefined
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
    const result = await applyAgentStatusHooksEnabled(
      true,
      { codexManagedAccounts: savedAccounts, disabledTuiAgents: ['codex'] },
      { agents: ['codex'], shouldHydrateShellPath: false }
    )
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

  it('preserves a saved home re-enabled while cleanup waits for its config lane', async () => {
    const id = 'reenabled'
    const managedHomePath = join(userData, 'codex-accounts', id, 'home')
    const configPath = join(managedHomePath, 'config.toml')
    mkdirSync(managedHomePath, { recursive: true })
    writeFileSync(join(managedHomePath, '.orca-managed-home'), `${id}\n`)
    await writeCodexTrustGrantLedgerHome(managedHomePath, homeGrant)
    const checked = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const lane = runExclusivelyForCodexTrustConfig(configPath, () => held.promise)
    io.afterHomeCheck = checked.resolve
    let enabled = false
    const disabled = applyAgentStatusHooksEnabled(
      true,
      {
        codexManagedAccounts: [
          { id, managedHomePath, email: '', createdAt: 0, updatedAt: 0, lastAuthenticatedAt: 0 }
        ],
        disabledTuiAgents: ['codex']
      },
      { agents: ['codex'], shouldHydrateShellPath: false, shouldContinue: () => enabled }
    )
    try {
      await Promise.race([
        checked.promise,
        disabled.then(() => {
          throw new Error('Expected the saved home check')
        })
      ])
      enabled = true
    } finally {
      held.resolve()
      await Promise.all([lane, disabled])
    }

    expect(readCodexTrustGrantLedgerHome(managedHomePath)).toEqual(homeGrant)
  })
})
