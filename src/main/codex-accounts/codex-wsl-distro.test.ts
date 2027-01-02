import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type {
  CodexManagedAccount,
  CodexManagedAccountSummary
} from '#shared/agent-accounts/managed-account-types'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  buildActiveCodexResetCreditExpectedScope,
  type CodexResetCreditExpectedScope
} from '#shared/agent-accounts/codex/codex-reset-credit-scope'
import { isStaleCodexPaneRecord } from '../codex/configuration/homes/codex-stale-pane-accounts'
import { buildPtyHostEnv } from '../pty/host-env/assembly'
import { codexAccountOfSpawn } from '../pty/host-env/codex-home'
import { createPtyShellLaunchPlan } from '../daemon/pty-subprocess/shell-launch-plan'
import { createLocalPtyLaunchPlan } from '../providers/local-pty/local-pty-launch-plan'
import { finalizeWindowsLocalPtySpawnEnvironment } from '../providers/local-pty/local-pty-windows-spawn-environment'
import {
  consumeCodexRateLimitResetCredit,
  fetchCodexRateLimits
} from '../rate-limits/providers/codex/codex-fetcher'
import { RateLimitService } from '../rate-limits/service/rate-limit-service'
import {
  getSelectedCodexAccountIdForTarget,
  pruneInvalidCodexRuntimeSelection,
  setSelectedCodexAccountIdForTarget
} from './account-management/runtime-selection'
import { CodexResetCreditCoordinator } from './reset-credits/codex-reset-credit-coordinator'
import {
  CodexResetCreditLedger,
  resetAccountScopeKey,
  resetScopeKey
} from './reset-credits/codex-reset-credit-ledger'

vi.mock('../../../mobile/src/platform/random-v4-uuid', () => ({
  randomV4Uuid: () => crypto.randomUUID()
}))
vi.mock('../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: vi.fn(async () => false)
}))
vi.mock('../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
vi.mock('../deepseek/deepseek-api-key-store', () => ({ hasDeepSeekApiKey: async () => false }))
vi.mock('../rate-limits/providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn(),
  consumeCodexRateLimitResetCredit: vi.fn(async () => 'reset')
}))

// Load the phone decoder without pulling the Expo project into the composite Node build.
type PhoneParams = { idempotencyKey: string; expectedScope: CodexResetCreditExpectedScope }
const { requestCodexResetCredit } = await vi.importActual<{
  requestCodexResetCredit: (
    client: { sendRequest: (method: string, params: PhoneParams) => Promise<unknown> },
    scope: CodexResetCreditExpectedScope
  ) => Promise<unknown>
}>('../../../mobile/src/accounts/usage/codex-reset-credit')

const target = { runtime: 'wsl', wslDistro: 'ubuntu' } as const
const selection = { host: 'windows', wsl: { Ubuntu: 'a' } }
const settings = { activeCodexManagedAccountIdsByRuntime: selection }

it('keeps host and unrelated WSL distro selections separate', () => {
  expect(getSelectedCodexAccountIdForTarget(settings)).toBe('windows')
  expect(
    getSelectedCodexAccountIdForTarget(settings, { ...target, wslDistro: 'Debian' })
  ).toBeNull()
})

it('preserves other saved spellings during pruning and registration', () => {
  const saved = { host: null, wsl: { Ubuntu: 'a', ubuntu: 'b' } }
  const accounts = ['a', 'b'].map((id, i) => ({
    id,
    email: 'a@example.invalid',
    managedHomeRuntime: 'wsl' as const,
    wslDistro: i ? 'ubuntu' : 'Ubuntu',
    managedHomePath: '',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }))
  const listed = pruneInvalidCodexRuntimeSelection(saved, accounts)
  expect(listed).toEqual(saved)
  const original = { ...target, wslDistro: 'Ubuntu' }
  expect(
    setSelectedCodexAccountIdForTarget(listed, 'a', original, undefined, 'registration')
  ).toEqual(saved)
  expect(
    setSelectedCodexAccountIdForTarget(listed, 'c', original, 'person', 'registration').wsl
  ).toEqual({ Ubuntu: 'c', ubuntu: 'b' })
})

it('keeps a WSL terminal attributable after switching accounts across distro spellings', () => {
  const platform = process.platform
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-wsl-account-'))
  const home = '\\\\wsl.localhost\\Ubuntu\\home\\Dev'
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    const env = buildPtyHostEnv(
      'test',
      {},
      {
        isPackaged: false,
        userDataPath,
        isWsl: true,
        wslDistro: 'ubuntu',
        launchCommand: 'codex',
        agentStatusHooksEnabled: false,
        selectedCodexHomePath: home
      }
    )
    // Older daemons compare the distro exactly before translating either variable.
    expect(env.CODEX_HOME).toBe('\\\\wsl.localhost\\ubuntu\\home\\Dev')
    expect(env.ORCA_CODEX_HOME).toBe(env.CODEX_HOME)
    const guest = { ...env }
    createPtyShellLaunchPlan(
      { cols: 80, rows: 24, cwd: '\\\\wsl$\\ubuntu\\home', sessionId: 'test' },
      guest
    )
    expect(guest.CODEX_HOME).toBe('/home/Dev')
    const record = codexAccountOfSpawn({
      spawn: { env },
      preparedCodexHomePath: home,
      preparedAccount: { selectionKey: 'wsl:ubuntu', accountId: 'a', homeRoute: 'account-home' },
      target
    })
    expect(
      record &&
        isStaleCodexPaneRecord(record, {
          activeCodexManagedAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'b' } }
        })
    ).toBe(true)
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
    rmSync(userDataPath, { recursive: true, force: true })
  }
})

it.each(['daemon', 'local'])(
  'preserves the case-sensitive guest home only in the matching distro (%s)',
  (mode) => {
    const platform = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      const launch = (distro: string) => {
        const spawn = { cols: 80, rows: 24, cwd: `\\\\wsl$\\${distro}\\home` }
        const env = { CODEX_HOME: '\\\\wsl.localhost\\Ubuntu\\home\\Dev' }
        if (mode === 'daemon') {
          createPtyShellLaunchPlan({ ...spawn, sessionId: 'test' }, env)
        } else {
          const plan = createLocalPtyLaunchPlan(spawn, () => ({}))
          if (!('shellPath' in plan)) {
            throw new Error('Unexpected deferred WSL plan')
          }
          finalizeWindowsLocalPtySpawnEnvironment({ spawn, plan, env })
        }
        return env.CODEX_HOME
      }
      expect(launch('Debian')).toBeUndefined()
      expect(launch('ubuntu')).toBe('/home/Dev')
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
    }
  }
)

it.skipIf(process.platform === 'win32').each([
  { shell: 'teamsh', path: 'tools:/usr/bin:/bin' },
  { shell: 'sh', path: '' }
])('keeps the Unix shell and its arguments with PATH="$path"', ({ shell, path }) => {
  const cwd = mkdtempSync(join(tmpdir(), 'orca-shell-path-'))
  try {
    const teamsh = join(cwd, 'tools', 'teamsh')
    if (shell === 'teamsh') {
      mkdirSync(join(cwd, 'tools'))
      writeFileSync(teamsh, '#!/bin/sh\n', { mode: 0o755 })
    }
    const env = { PATH: path }
    const plan = createPtyShellLaunchPlan(
      {
        sessionId: 'test',
        cols: 80,
        rows: 24,
        cwd,
        shellOverride: shell,
        terminalShellArgs: ['--team']
      },
      env
    )
    expect(plan.shellPath).toEqual(
      shell === 'teamsh' ? teamsh : expect.stringMatching(/^\/(usr\/)?bin\/sh$/)
    )
    expect(plan.shellArgs).toEqual(['--team'])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

it('reuses a pending credit after reload under another spelling', () => {
  const scope = { target, accountId: 'a', accountRevision: 1, offerRevision: 'v1:test' }
  const ledger = new CodexResetCreditLedger({
    getCodexResetCreditAttemptLedger: () => ({
      version: 1,
      attempts: [
        {
          state: 'providerPending',
          idempotencyKey: 'existing',
          expectedScope: { ...scope, target: { ...target, wslDistro: 'Ubuntu' } }
        }
      ]
    }),
    replaceCodexResetCreditAttemptLedgerAndFlush: vi.fn()
  })
  expect(ledger.hasPendingForTarget(target)).toBe(true)
  expect(ledger.getUnresolvedKey(resetAccountScopeKey(scope))).toBe('existing')
  expect(ledger.findAttemptFor('new', resetScopeKey(scope), 'other')?.idempotencyKey).toBe(
    'existing'
  )
})

it('clears another spelling usage on error and still retries a reset once across spellings', async () => {
  const makeAccount = (id: string, wslDistro: string): CodexManagedAccount => ({
    id,
    email: `${id}@example.invalid`,
    managedHomeRuntime: 'wsl',
    wslDistro,
    managedHomePath: `\\\\wsl.localhost\\${wslDistro}\\home\\${id}`,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  })
  const fixedNow = 1_800_000_000_000
  const makeReading = (usedPercent: number, availableCount = 1): ProviderRateLimits => ({
    provider: 'codex',
    session: {
      usedPercent,
      windowMinutes: 300,
      resetsAt: fixedNow + 10_000_000,
      resetDescription: '5h'
    },
    weekly: null,
    updatedAt: fixedNow,
    error: null,
    status: 'ok',
    rateLimitResetCredits: { availableCount, credits: [] }
  })
  type CoordinatorDeps = ConstructorParameters<typeof CodexResetCreditCoordinator>[0]
  type ResetLedger = ReturnType<
    ConstructorParameters<typeof CodexResetCreditLedger>[0]['getCodexResetCreditAttemptLedger']
  >
  const makeRig = (wsl: Record<string, string | null>, accounts: CodexManagedAccount[]) => {
    const settings = {
      activeCodexManagedAccountIdsByRuntime: { host: null, wsl },
      codexManagedAccounts: accounts,
      activeCodexManagedAccountId: null
    }
    let ledger: ResetLedger = { version: 1, attempts: [] }
    const limits = new RateLimitService()
    limits.setCodexHomePathResolver((nextTarget) => {
      const account = accounts.find(
        (entry) => entry.id === getSelectedCodexAccountIdForTarget(settings, nextTarget)
      )
      return {
        kind: 'ready',
        codexHomePath: account?.managedHomePath ?? '\\\\wsl.localhost\\Ubuntu\\home\\u\\.codex'
      }
    })
    let queue: Promise<unknown> = Promise.resolve()
    const serializeMutation: CoordinatorDeps['serializeMutation'] = <T>(
      operation: () => Promise<T>
    ): Promise<T> => {
      const next = queue.then(operation, operation)
      queue = next
      return next
    }
    const toSummary = (account: CodexManagedAccount): CodexManagedAccountSummary => account
    const storeStub = {
      getSettings: () => settings,
      updateSettings: vi.fn(),
      parts: {
        codexResetCredits: {
          getCodexResetCreditAttemptLedger: () => ledger,
          replaceCodexResetCreditAttemptLedgerAndFlush: async (next: ResetLedger) => {
            ledger = next
          }
        }
      }
    }
    const deps: CoordinatorDeps = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the store methods read by CodexResetCreditCoordinator.
      store: storeStub as unknown as CoordinatorDeps['store'],
      rateLimits: limits,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: managed-account consume never reads runtimeHome.
      runtimeHome: {} as CoordinatorDeps['runtimeHome'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WSL consume never calls host managedHomePaths.
      managedHomePaths: {} as CoordinatorDeps['managedHomePaths'],
      serializeMutation,
      getSnapshot: async () => ({
        accounts,
        activeAccountId: null,
        activeAccountIdsByRuntime: settings.activeCodexManagedAccountIdsByRuntime
      }),
      toSummary
    }
    const coordinator = () => new CodexResetCreditCoordinator(deps)
    return { limits, coordinator, accounts, wsl }
  }

  const conflictRig = makeRig({ Ubuntu: 'a', ubuntu: 'b' }, [
    makeAccount('a', 'Ubuntu'),
    makeAccount('b', 'ubuntu')
  ])
  vi.mocked(fetchCodexRateLimits).mockImplementation(async (options) =>
    options?.codexHomePath?.endsWith('a')
      ? makeReading(97)
      : {
          provider: 'codex',
          session: null,
          weekly: null,
          updatedAt: fixedNow,
          error: 'offline',
          status: 'error'
        }
  )
  await conflictRig.limits.refreshCodexForTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' }, true)
  await conflictRig.limits.refreshCodexForTarget({ runtime: 'wsl', wslDistro: 'ubuntu' }, true)
  const conflictState = await conflictRig.limits.getState()
  expect(conflictState.codex?.status).toBe('error')
  expect(conflictState.codex?.session).toBeNull()
  expect(
    buildActiveCodexResetCreditExpectedScope({
      codex: {
        accounts: conflictRig.accounts,
        activeAccountIdsByRuntime: { host: null, wsl: conflictRig.wsl }
      },
      rateLimits: conflictState
    })
  ).toBeNull()

  vi.mocked(consumeCodexRateLimitResetCredit).mockClear()
  let retryReading = makeReading(97, 2)
  vi.mocked(fetchCodexRateLimits).mockImplementation(async () => retryReading)
  const retryRig = makeRig({ Ubuntu: 'a' }, [makeAccount('a', 'Ubuntu')])
  await retryRig.limits.refreshCodexForTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' }, true)
  const scopeAt = async (rig: typeof retryRig) =>
    buildActiveCodexResetCreditExpectedScope({
      codex: {
        accounts: rig.accounts,
        activeAccountIdsByRuntime: { host: null, wsl: rig.wsl }
      },
      rateLimits: await rig.limits.getState()
    })
  const spent = new Set<string>()
  vi.mocked(consumeCodexRateLimitResetCredit).mockImplementation(async ({ idempotencyKey }) => {
    if (!spent.has(idempotencyKey)) {
      spent.add(idempotencyKey)
      throw new Error('timeout')
    }
    retryReading = makeReading(0, 2 - spent.size)
    return 'reset'
  })
  await expect(retryRig.coordinator().consume('first', (await scopeAt(retryRig))!)).rejects.toThrow(
    'timeout'
  )
  await retryRig.limits.refreshCodexForTarget({ runtime: 'wsl', wslDistro: 'ubuntu' }, true)
  const retryScope = await scopeAt(retryRig)
  expect(retryScope).not.toBeNull()
  const phoneFor = (coordinator: CodexResetCreditCoordinator) => ({
    sendRequest: async (_method: string, { idempotencyKey, expectedScope }: PhoneParams) => {
      const { codex, rateLimits, ...reply } = await coordinator.consume(
        idempotencyKey,
        expectedScope
      )
      const snapshot = { claude: { accounts: [], activeAccountId: null }, codex, rateLimits }
      return { id: 'retry', ok: true, result: { ...reply, snapshot } }
    }
  })
  for (const phase of ['pending', 'settled']) {
    await expect(
      requestCodexResetCredit(phoneFor(retryRig.coordinator()), retryScope!),
      phase
    ).resolves.toMatchObject({
      outcome: 'reset'
    })
  }
  expect([...spent]).toEqual(['first'])
  const liveAfterRetry = await retryRig.limits.getState()
  expect(liveAfterRetry.codex?.session?.usedPercent).toBe(0)
  expect(liveAfterRetry.codex?.rateLimitResetCredits?.availableCount).toBe(1)
  expect(
    vi
      .mocked(consumeCodexRateLimitResetCredit)
      .mock.calls.map(([options]) => options.idempotencyKey)
  ).toEqual(['first', 'first'])

  const concurrent = makeRig({ Ubuntu: 'a' }, [makeAccount('a', 'Ubuntu')])
  const phone = phoneFor(concurrent.coordinator())
  retryReading = makeReading(97, 2)
  await concurrent.limits.refreshCodexForTarget({ ...target, wslDistro: 'Ubuntu' }, true)
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<'reset'>()
  vi.mocked(consumeCodexRateLimitResetCredit)
    .mockClear()
    .mockImplementationOnce(() => {
      started.resolve()
      return finish.promise
    })
  const original = (await scopeAt(concurrent))!
  const first = requestCodexResetCredit(phone, original)
  await started.promise
  await concurrent.limits.refreshCodexForTarget(target, true)
  const alternate = (await scopeAt(concurrent))!
  const joined = requestCodexResetCredit(phone, alternate)
  retryReading = makeReading(0, 1)
  finish.resolve('reset')
  for (const result of await Promise.all([first, joined])) {
    expect(result).toMatchObject({
      outcome: 'reset',
      snapshot: {
        rateLimits: {
          codex: { session: { usedPercent: 0 }, rateLimitResetCredits: { availableCount: 1 } }
        }
      }
    })
  }
  const moved = makeRig({ Ubuntu: 'a' }, [makeAccount('a', 'Ubuntu')])
  await moved.limits.refreshCodexForTarget({ ...target, wslDistro: 'Debian' }, true)
  const movedPhone = phoneFor(moved.coordinator())
  const refusals = await Promise.all(
    [original, alternate].map((scope) => requestCodexResetCredit(movedPhone, scope))
  )
  for (const refusal of refusals) {
    expect(refusal).toMatchObject({
      status: 'rejectedBeforeProvider',
      reason: 'targetChanged',
      snapshot: { rateLimits: { codexTarget: { wslDistro: 'Debian' } } }
    })
  }
  expect(consumeCodexRateLimitResetCredit).toHaveBeenCalledTimes(1)

  vi.mocked(consumeCodexRateLimitResetCredit).mockClear()
  vi.mocked(fetchCodexRateLimits).mockResolvedValue(makeReading(97, 2))
  await conflictRig.limits.refreshCodexForTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' }, true)
  const conflictScopeForA = buildActiveCodexResetCreditExpectedScope({
    codex: {
      accounts: conflictRig.accounts,
      activeAccountIdsByRuntime: { host: null, wsl: conflictRig.wsl }
    },
    rateLimits: await conflictRig.limits.getState()
  })
  expect(conflictScopeForA).not.toBeNull()
  vi.mocked(consumeCodexRateLimitResetCredit).mockRejectedValueOnce(new Error('timeout'))
  await expect(conflictRig.coordinator().consume('conflict-1', conflictScopeForA!)).rejects.toThrow(
    'timeout'
  )
  await conflictRig.limits.refreshCodexForTarget({ runtime: 'wsl', wslDistro: 'ubuntu' }, true)
  await expect(
    conflictRig.coordinator().consume('conflict-1', conflictScopeForA!)
  ).rejects.toMatchObject({ reason: 'accountChanged' })
  await conflictRig.limits.refreshCodexForTarget({ runtime: 'wsl', wslDistro: 'Debian' }, true)
  await expect(
    conflictRig.coordinator().consume('conflict-1', conflictScopeForA!)
  ).rejects.toMatchObject({ reason: 'targetChanged' })
  expect(consumeCodexRateLimitResetCredit).toHaveBeenCalledTimes(1)
})
