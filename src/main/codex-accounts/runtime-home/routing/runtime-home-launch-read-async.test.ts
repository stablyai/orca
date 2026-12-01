import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Store } from '../../../persistence/loading-store/store'
import { createSettings } from '../runtime-home-settings-test-fixtures'
import {
  createCodexAccountRecord,
  createManagedAuth,
  createStore,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home-service-test-harness'
import { hasCustomCodexHomeOverrideForLaunch } from '../../../codex/configuration/homes/codex-real-home-path'
import { resolveHostCodexManagedHomeVerdict } from '../../managed-homes/host-codex-managed-home-ownership'
import type {
  CodexHomeReadFacts,
  CodexHomeReadJob
} from '../../managed-homes/codex-home-read-worker'

vi.mock('electron', () => ({ app: { getPath: () => testState.userDataDir } }))
beforeEach(() => installFakeAppEnvironment({ getPath: () => testState.userDataDir }))
vi.mock(import('node:os'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, homedir: () => testState.fakeHomeDir }
})

function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime-home service reads only getSettings and updateSettings, which the double implements; Store is a class, so a structural double cannot satisfy it without the cast.
  return store as unknown as Store
}

// The worker's own computation, run in process: the same two shared checks.
async function readInProcess(job: CodexHomeReadJob): Promise<CodexHomeReadFacts> {
  const verdict = job.ownership ? resolveHostCodexManagedHomeVerdict(job.ownership) : null
  return {
    customOverride: hasCustomCodexHomeOverrideForLaunch(job.launchEnv),
    verdict:
      verdict?.kind === 'indeterminate'
        ? { kind: 'indeterminate' as const, error: String(verdict.error) }
        : verdict
  }
}

async function bothReads(settings: ReturnType<typeof createSettings>, env: Record<string, string>) {
  const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
  const service = new CodexRuntimeHomeService(asStore(createStore(settings)))
  const sync = (() => {
    try {
      return { home: service.resolveHostCodexHomePathForLaunchReadOnly(env) }
    } catch (error) {
      return { error: String(error) }
    }
  })()
  const async = await service
    .resolveHostCodexHomePathForLaunchReadOnlyAsync(env, readInProcess)
    .then(
      (home) => ({ home }),
      (error: unknown) => ({ error: String(error) })
    )
  return { sync, async }
}

describe('resolveHostCodexHomePathForLaunchReadOnlyAsync', () => {
  beforeEach(() => {
    setupRuntimeHomeTest()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    teardownRuntimeHomeTest()
  })

  it('decides as the synchronous read for every selection and home state', async () => {
    const owned = createManagedAuth(testState.userDataDir, 'account-a', '{}')
    const mismatched = createManagedAuth(testState.userDataDir, 'account-b', '{}')
    writeFileSync(join(mismatched, '.orca-managed-home'), 'someone-else\n', 'utf-8')
    const missing = join(testState.userDataDir, 'codex-accounts', 'account-c', 'home')
    const accounts = [
      createCodexAccountRecord('account-a', 'a@example.com', 'acct-a', owned),
      createCodexAccountRecord('account-b', 'b@example.com', 'acct-b', mismatched),
      createCodexAccountRecord('account-c', 'c@example.com', 'acct-c', missing)
    ]
    const customHome = join(testState.fakeHomeDir, 'elsewhere-codex')
    mkdirSync(customHome, { recursive: true })
    const envs: Record<string, string>[] = [
      { HOME: testState.fakeHomeDir },
      { HOME: testState.fakeHomeDir, CODEX_HOME: customHome }
    ]
    for (const active of [null, 'account-a', 'account-b', 'account-c']) {
      for (const realHomeRoutable of [true, false]) {
        for (const env of envs) {
          const settings = createSettings({
            realHomeRoutable,
            codexManagedAccounts: accounts,
            activeCodexManagedAccountId: active,
            activeCodexManagedAccountIdsByRuntime: { host: active, wsl: {} }
          })
          const { sync, async } = await bothReads(settings, env)
          expect(async).toEqual(sync)
        }
      }
    }
    rmSync(customHome, { recursive: true, force: true })
  })

  it('discards a stale read when the selected owner changes mid-flight and re-reads for the new owner', async () => {
    const ownedA = createManagedAuth(testState.userDataDir, 'account-a', '{}')
    const ownedB = createManagedAuth(testState.userDataDir, 'account-b', '{}')
    const accounts = [
      createCodexAccountRecord('account-a', 'a@example.com', 'acct-a', ownedA),
      createCodexAccountRecord('account-b', 'b@example.com', 'acct-b', ownedB)
    ]
    const store = createStore(
      createSettings({
        realHomeRoutable: true,
        codexManagedAccounts: accounts,
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const service = new CodexRuntimeHomeService(asStore(store))
    const seenAccountIds: (string | undefined)[] = []

    const resolved = await service.resolveHostCodexHomePathForLaunchReadOnlyAsync(
      { HOME: testState.fakeHomeDir },
      async (job) => {
        seenAccountIds.push(job.ownership?.expectedAccountId)
        if (seenAccountIds.length === 1) {
          // Owner switches while the first worker read is in flight.
          store.updateSettings({
            activeCodexManagedAccountId: 'account-b',
            activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
          })
        }
        return readInProcess(job)
      }
    )

    expect(seenAccountIds).toEqual(['account-a', 'account-b'])
    expect(resolved).toBe(ownedB)
  })

  it('throws temporarily unavailable on indeterminate verdicts and rejects when aborted', async () => {
    const ownedA = createManagedAuth(testState.userDataDir, 'account-a', '{}')
    const store = createStore(
      createSettings({
        realHomeRoutable: true,
        codexManagedAccounts: [
          createCodexAccountRecord('account-a', 'a@example.com', 'acct-a', ownedA)
        ],
        activeCodexManagedAccountId: 'account-a',
        activeCodexManagedAccountIdsByRuntime: { host: 'account-a', wsl: {} }
      })
    )
    const { CodexRuntimeHomeService } = await import('../../runtime-home-service')
    const { ManagedCodexHomeTemporarilyUnavailableError } =
      await import('../../managed-homes/host-codex-managed-home-ownership')
    const service = new CodexRuntimeHomeService(asStore(store))

    await expect(
      service.resolveHostCodexHomePathForLaunchReadOnlyAsync(
        { HOME: testState.fakeHomeDir },
        async () => ({
          customOverride: false,
          verdict: { kind: 'indeterminate', error: 'EACCES' }
        })
      )
    ).rejects.toBeInstanceOf(ManagedCodexHomeTemporarilyUnavailableError)

    const controller = new AbortController()
    controller.abort(new Error('read aborted'))
    await expect(
      service.resolveHostCodexHomePathForLaunchReadOnlyAsync(
        { HOME: testState.fakeHomeDir },
        readInProcess,
        { signal: controller.signal }
      )
    ).rejects.toThrow('read aborted')
  })
})
