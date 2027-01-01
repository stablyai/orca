import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { buildShownCodexResetOffer } from '#shared/agent-accounts/codex/codex-reset-credit-scope'
import { registerRateLimitHandlers } from '../../ipc/rate-limits'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { normalizeClaudeRuntimeSelection } from '../../claude-accounts/selection/runtime-selection'
import { normalizeCodexRuntimeSelection } from '../../codex-accounts/account-management/runtime-selection'
import { createCodexAuthJson } from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import {
  closeTestStores,
  createStore,
  testState,
  writeDataFile
} from '../../persistence/persistence-test-harness'
import {
  claudeAcct,
  finishCodexHistoryPasses,
  makeClaude,
  makeCodex,
  seedCodex,
  seedProvider
} from './host-account-pick.test-fixture'

const homeState = vi.hoisted(() => ({ homeDir: '' }))
let previousUserDataPath: string | undefined

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  homedir: () => homeState.homeDir || tmpdir()
}))
vi.mock('../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readKeychainPassword: async () => null
}))

describe('host account pick provenance', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-host-pick-data-'))
    homeState.homeDir = mkdtempSync(join(tmpdir(), 'orca-host-pick-home-'))
    previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    process.env.ORCA_USER_DATA_PATH = testState.dir
    mkdirSync(join(homeState.homeDir, '.codex'), { recursive: true })
  })

  afterEach(async () => {
    await finishCodexHistoryPasses()
    await closeTestStores()
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(homeState.homeDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it.each(['claude', 'codex'] as const)(
    '%s tracks person/automatic/re-pick, strips hostPick from replies, and updates on WSL/remove/prune',
    async (provider) => {
      const h = seedProvider(provider)
      const person = (id: string | null) => ({
        id,
        by: 'person',
        ...(provider === 'claude' ? { keep: true } : {})
      })

      const selected = await h.select('a')
      expect(h.read()).toEqual({ host: 'a', wsl: {}, hostPick: person('a') })
      expect(selected.activeAccountIdsByRuntime).toEqual({ host: 'a', wsl: {} })
      expect('hostPick' in (selected.activeAccountIdsByRuntime ?? {})).toBe(false)

      await h.selectAuto('b')
      expect(h.read()?.hostPick).toEqual({ id: 'b', by: 'automatic' })
      expect((await h.list()).activeAccountIdsByRuntime).toEqual({ host: 'b', wsl: {} })

      await h.select('b')
      expect(h.read()?.hostPick).toEqual(person('b'))
      await h.select(null)
      expect(h.read()).toEqual({ host: null, wsl: {}, hostPick: person(null) })

      await h.select('a')
      await h.selectWsl()
      expect(h.read()).toEqual({
        host: 'a',
        wsl: { Ubuntu: 'wsl-1' },
        hostPick: person('a')
      })

      await h.remove('b')
      expect(h.read()?.hostPick).toEqual(person('a'))
      await h.remove('a')
      // Kept sessions stay on their own accounts when the selected one is removed.
      expect(h.read()).toEqual({
        host: null,
        wsl: { Ubuntu: 'wsl-1' },
        ...(provider === 'claude' ? { hostPick: person(null) } : {})
      })

      h.setPrune(
        { host: 'a', wsl: { Ubuntu: 'gone' }, hostPick: { id: 'a', by: 'automatic' } },
        true
      )
      await h.list()
      expect(h.read()).toEqual({
        host: 'a',
        wsl: { Ubuntu: null },
        hostPick: { id: 'a', by: 'automatic' }
      })
      h.setPrune(
        { host: 'a', wsl: { Ubuntu: null }, hostPick: { id: 'a', by: 'automatic' } },
        false
      )
      await h.list()
      expect(h.read()).toEqual({ host: null, wsl: { Ubuntu: null } })
    }
  )

  it('restores both fields on Claude select and Codex add rollbacks, and drops hostPick on Codex repairs', async () => {
    const [homeA, acctA] = seedCodex('a')
    const [, acctB] = seedCodex('b')
    writeDataFile({
      schemaVersion: 1,
      settings: {
        claudeManagedAccounts: [claudeAcct('a'), claudeAcct('b')],
        codexManagedAccounts: [acctA, acctB]
      }
    })
    const store = createStore()
    const syncClaude = vi.fn(async () => {})
    const claude = makeClaude(store, syncClaude)
    const { service: codex, runtimeHome } = makeCodex(store)

    await claude.selectHostAccountIfIdle('b', () => {})
    syncClaude.mockRejectedValueOnce(new Error('sync failed'))
    await expect(claude.selectAccount('a')).rejects.toThrow('sync failed')
    expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime).toEqual({
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    })

    const sourceHome = join(testState.dir, 'import-c')
    mkdirSync(sourceHome, { recursive: true })
    writeFileSync(
      join(sourceHome, 'auth.json'),
      createCodexAuthJson('c@example.test', 'acct-c', 'c')
    )
    await codex.selectHostAccountIfIdle('b', () => {})
    const syncSpy = vi.spyOn(runtimeHome, 'syncForCurrentSelection').mockImplementationOnce(() => {
      throw new Error('sync exploded')
    })
    await expect(codex.addAccountFromHome(sourceHome, { runtime: 'host' })).rejects.toThrow(
      'sync exploded'
    )
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    })
    syncSpy.mockRestore()

    const added = await codex.addAccountFromHome(sourceHome, { runtime: 'host' })
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: added.activeAccountId,
      by: 'person'
    })

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await codex.selectAccount('a')
    await runtimeHome.prepareAccountHistory(homeA)
    rmSync(homeA, { recursive: true, force: true })
    runtimeHome.syncForCurrentSelection()
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: {}
    })

    store.updateSettings({
      activeCodexManagedAccountId: 'missing',
      activeCodexManagedAccountIdsByRuntime: {
        host: 'missing',
        wsl: {},
        hostPick: { id: 'missing', by: 'person' }
      }
    })
    runtimeHome.syncForCurrentSelection()
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: null,
      wsl: {}
    })
    warn.mockRestore()
  })

  it('keeps the working Codex login when staged credentials have no identity', async () => {
    const [home, account] = seedCodex('a')
    const path = join(home, 'auth.json')
    const original = readFileSync(path)
    writeDataFile({ schemaVersion: 1, settings: { codexManagedAccounts: [account] } })
    const { service } = makeCodex(createStore())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: substitute only the external login.
    const cli = service as unknown as {
      runCodexLogin: (attempt: unknown, home: string) => Promise<void>
    }
    vi.spyOn(cli, 'runCodexLogin').mockImplementation(async (_attempt, staging) => {
      writeFileSync(join(staging, 'auth.json'), '{}')
    })
    await expect(service.reauthenticateAccount('a')).rejects.toThrow(
      'could not resolve the account email'
    )
    const actual = readFileSync(path)
    expect(actual.length).toBe(original.length)
    expect(actual.equals(original)).toBe(true)
  })

  it('reauthenticate sets person only when activating empty host, else preserves prior hostPick', async () => {
    const [, acctA] = seedCodex('a')
    const [, acctB] = seedCodex('b')
    writeDataFile({ schemaVersion: 1, settings: { codexManagedAccounts: [acctA, acctB] } })
    const store = createStore()
    const { service: codex } = makeCodex(store)
    const login = (_attempt: unknown, stagingHome: string) => {
      writeFileSync(
        join(stagingHome, 'auth.json'),
        createCodexAuthJson('a@example.test', 'acct-a', 'a2')
      )
      return Promise.resolve()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spying on private runCodexLogin runs real registration without spawning the CLI.
    const codexWithLogin = codex as unknown as { runCodexLogin: typeof login }
    const loginSpy = vi.spyOn(codexWithLogin, 'runCodexLogin').mockImplementation(login)

    await codex.reauthenticateAccount('a', { activateIfSelectionWasEmpty: true })
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime?.hostPick).toEqual({
      id: 'a',
      by: 'person'
    })

    await vi.waitFor(() => expect(codex.accountMutationIdle()).toBe(true))
    await codex.selectHostAccountIfIdle('b', () => {})
    loginSpy.mockImplementationOnce((attempt, stagingHome) => {
      store.updateSettings({
        activeCodexManagedAccountId: null,
        activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
      })
      return login(attempt, stagingHome)
    })
    await codex.reauthenticateAccount('a')
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    })
  })

  it('reloads hostPick from disk and ignores malformed or mismatched values', async () => {
    const [, acctB] = seedCodex('b')
    writeDataFile({
      schemaVersion: 1,
      settings: { claudeManagedAccounts: [claudeAcct('a')], codexManagedAccounts: [acctB] }
    })
    const store1 = createStore()
    await makeClaude(store1).selectAccount('a')
    await makeCodex(store1).service.selectHostAccountIfIdle('b', () => {})
    await store1.flushAsync()
    await closeTestStores()

    const store2 = createStore()
    expect(normalizeClaudeRuntimeSelection(store2.getSettings())).toEqual({
      host: 'a',
      wsl: {},
      hostPick: { id: 'a', by: 'person', keep: true }
    })
    expect(normalizeCodexRuntimeSelection(store2.getSettings())).toEqual({
      host: 'b',
      wsl: {},
      hostPick: { id: 'b', by: 'automatic' }
    })

    const invalidPicks: unknown[] = [
      { id: 'a', by: 'future-source' },
      { id: 'a', by: 'person', keep: false },
      { id: 'a', by: 'person', keep: 'yes' },
      { id: 42, by: 'person' },
      { id: '', by: 'person' },
      { by: 'person' },
      { id: 'b', by: 'person' },
      'person',
      null,
      []
    ]
    for (const badPick of invalidPicks) {
      const raw = {
        activeClaudeManagedAccountId: 'a',
        activeClaudeManagedAccountIdsByRuntime: { host: 'a', wsl: {}, hostPick: badPick },
        activeCodexManagedAccountId: 'a',
        activeCodexManagedAccountIdsByRuntime: { host: 'a', wsl: {}, hostPick: badPick }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: intentionally feeds malformed persisted JSON into the runtime-selection normalizers.
      const settings = raw as unknown as Partial<GlobalSettings>
      expect(normalizeClaudeRuntimeSelection(settings)).toEqual({ host: 'a', wsl: {} })
      expect(normalizeCodexRuntimeSelection(settings)).toEqual({ host: 'a', wsl: {} })
    }
  })

  it('spends a Codex reset only for the account and offer the window shows', async () => {
    const [homeA, acctA] = seedCodex('a')
    const [homeB, acctB] = seedCodex('b')
    writeDataFile({ schemaVersion: 1, settings: { codexManagedAccounts: [acctA, acctB] } })
    const store = createStore()
    const reading = (updatedAt: number): ProviderRateLimits => ({
      provider: 'codex',
      session: { usedPercent: 100, windowMinutes: 300, resetsAt: null, resetDescription: null },
      weekly: null,
      updatedAt,
      error: null,
      status: 'ok',
      rateLimitResetCredits: { availableCount: 1 }
    })
    const state = { ...createEmptyRateLimitState(), codex: reading(1) }
    const spentFrom: (string | null)[] = []
    const attemptKeys: string[] = []
    let answerLost = false
    const { service } = makeCodex(store, {
      getState: async () => state,
      consumeCodexRateLimitResetCredit: async (options) => {
        spentFrom.push(options.codexHomePath)
        attemptKeys.push(options.idempotencyKey)
        if (answerLost) {
          throw new Error('answer lost')
        }
        return { outcome: 'reset', state }
      }
    })
    const handlers = new Map<string, (...args: never[]) => unknown>()
    const ipc: IpcHandleRegistrar = {
      handle: (channel, handler) => void handlers.set(channel, handler)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reset handler only reaches the account service.
    registerRateLimitHandlers({} as RateLimitService, service, () => store.getSettings(), ipc)
    const click = (...args: unknown[]) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: arguments as the window sends them.
      handlers.get('rateLimits:consumeCodexResetCredit')!(...([null, ...args] as never[]))
    const shown = () =>
      buildShownCodexResetOffer({
        target: state.codexTarget,
        accountId: store.getSettings().activeCodexManagedAccountIdsByRuntime?.host ?? null,
        accounts: store.getSettings().codexManagedAccounts,
        limits: state.codex
      })
    const refused = { outcome: null, state }

    const shownSystemLogin = shown()
    await service.selectAccount('a')
    const shownA = shown()
    await service.selectAccount('b')
    state.codex = reading(2)
    expect(await click(shownA)).toEqual(refused)
    expect(await click(shownSystemLogin)).toEqual(refused)
    expect(await click()).toEqual(refused)
    expect(spentFrom).toEqual([])

    const settledB = shown()
    expect(await click(settledB)).toEqual({ outcome: 'reset', state })
    await service.selectAccount('a')
    expect(await click(settledB)).toEqual(refused)
    expect(spentFrom).toEqual([homeB])

    // An unknown outcome stays an error, so the window keeps offering Retry for the same attempt.
    answerLost = true
    const unknownA = shown()
    await expect(click(unknownA)).rejects.toThrow('answer lost')
    answerLost = false
    await service.selectAccount('b')
    await expect(click(unknownA)).rejects.toThrow('account changed')
    expect(spentFrom).toEqual([homeB, homeA])
    await service.selectAccount('a')
    expect(await click(unknownA)).toEqual({ outcome: 'reset', state })
    expect(attemptKeys[2]).toBe(attemptKeys[1])

    await service.selectAccount(null)
    const staleSystemLogin = shown()
    state.codex = reading(3)
    expect(await click(staleSystemLogin)).toEqual(refused)
    expect(await click(shown())).toEqual({ outcome: 'reset', state })
    expect(spentFrom).toHaveLength(4)
  })
})
