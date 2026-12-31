import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountRuntimeSelection,
  CodexManagedAccount
} from '#shared/agent-accounts/managed-account-types'
import { ClaudeAccountService } from '../../claude-accounts/service'
import { CodexAccountService } from '../../codex-accounts/service'
import { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { createStore, testState, writeDataFile } from '../../persistence/persistence-test-harness'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export const claudeAcct = (
  id: string,
  extra: Partial<ClaudeManagedAccount> = {}
): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.test`,
  managedAuthPath: '',
  managedAuthRuntime: 'host',
  wslDistro: null,
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1,
  ...extra
})

export const seedCodex = (id: string): [string, CodexManagedAccount] => {
  const home = createManagedAuth(
    testState.dir,
    id,
    createCodexAuthJson(`${id}@example.test`, `acct-${id}`, id)
  )
  return [
    home,
    {
      ...createCodexAccountRecord(id, `${id}@example.test`, `acct-${id}`, home),
      managedHomeRuntime: 'host',
      wslDistro: null
    }
  ]
}

export function makeClaude(store: ReturnType<typeof createStore>, sync = vi.fn(async () => {})) {
  const personal = () => join(testState.dir, 'claude-personal')
  return new ClaudeAccountService(
    store,
    {
      evictInactiveClaudeCache: vi.fn(),
      refreshForClaudeAccountChange: vi.fn(async () => createEmptyRateLimitState())
    },
    {
      router: {
        accountHome: (id: string) => join(testState.dir, 'claude-homes', id),
        userConfigDir: personal,
        systemDefaultHome: personal,
        copiedLoginIntoSystemDefault: () => false,
        copiedLoginIntoSystemDefaultAsync: async () => false,
        coveredBySystemDefault: () => true,
        userHome: homedir(),
        systemDefaultLoginAsync: async () => null
      },
      syncForCurrentSelection: sync,
      publishAll: vi.fn(async () => {}),
      prepareAccountFolder: vi.fn(),
      removeAccountFolder: vi.fn(async () => 'removed' as const),
      getRuntimeConfigDir: personal
    }
  )
}

const codexRuntimeHomes: CodexRuntimeHomeService[] = []

/** Selecting an account links its history in the background; asking for it again joins that pass. */
export async function finishCodexHistoryPasses(): Promise<void> {
  for (const runtimeHome of codexRuntimeHomes.splice(0)) {
    await Promise.all(
      runtimeHome
        .getManagedHostAccountHomesForSessionDiscovery()
        .map((home) => runtimeHome.prepareAccountHistory(home))
    )
  }
}

export function makeCodex(
  store: ReturnType<typeof createStore>,
  resets: Partial<Pick<RateLimitService, 'getState' | 'consumeCodexRateLimitResetCredit'>> = {}
) {
  const rateLimits = {
    ...resets,
    refreshForCodexAccountChange: vi.fn(async () => createEmptyRateLimitState()),
    evictInactiveCodexCache: vi.fn(),
    deleteAccountReadings: vi.fn()
  }
  const runtimeHome = new CodexRuntimeHomeService(store)
  codexRuntimeHomes.push(runtimeHome)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CodexAccountService only calls these stubbed methods during selection/add/remove and resets; RateLimitService is a class.
  const typedRateLimits = rateLimits as unknown as RateLimitService
  return { service: new CodexAccountService(store, typedRateLimits, runtimeHome), runtimeHome }
}

export function seedProvider(provider: 'claude' | 'codex') {
  const isClaude = provider === 'claude'
  const [, acctA] = isClaude ? ['', null] : seedCodex('a')
  const [, acctB] = isClaude ? ['', null] : seedCodex('b')
  writeDataFile({
    schemaVersion: 1,
    settings: isClaude
      ? {
          claudeManagedAccounts: [
            claudeAcct('a'),
            claudeAcct('b'),
            claudeAcct('wsl-1', {
              managedAuthPath:
                '\\\\wsl$\\Ubuntu\\home\\u\\.local\\share\\orca\\claude-profiles\\wsl-1\\home',
              managedAuthRuntime: 'wsl',
              wslDistro: 'Ubuntu',
              wslLinuxAuthPath: '/home/u/.local/share/orca/claude-profiles/wsl-1/home'
            })
          ]
        }
      : {
          codexManagedAccounts: [
            acctA!,
            acctB!,
            {
              ...createCodexAccountRecord(
                'wsl-1',
                'wsl@example.test',
                'acct-wsl',
                '\\\\wsl$\\Ubuntu\\home\\u\\.orca-codex\\wsl-1'
              ),
              managedHomeRuntime: 'wsl',
              wslDistro: 'Ubuntu',
              wslLinuxHomePath: '/home/u/.orca-codex/wsl-1'
            }
          ]
        }
  })
  const store = createStore()
  const svc = isClaude ? makeClaude(store) : makeCodex(store).service
  return {
    read: () =>
      isClaude
        ? store.getSettings().activeClaudeManagedAccountIdsByRuntime
        : store.getSettings().activeCodexManagedAccountIdsByRuntime,
    select: (id: string | null) => svc.selectAccount(id),
    selectWsl: () => svc.selectAccountForTarget('wsl-1', { runtime: 'wsl', wslDistro: 'Ubuntu' }),
    selectAuto: async (id: string) => {
      await vi.waitFor(() => expect(svc.accountMutationIdle()).toBe(true))
      return svc.selectHostAccountIfIdle(id, () => {})
    },
    remove: (id: string) => svc.removeAccount(id),
    list: async () => svc.listAccounts(),
    setPrune: (sel: ClaudeManagedAccountRuntimeSelection, keepA: boolean) =>
      store.updateSettings(
        isClaude
          ? {
              claudeManagedAccounts: keepA ? [claudeAcct('a')] : [],
              activeClaudeManagedAccountId: sel.host,
              activeClaudeManagedAccountIdsByRuntime: sel
            }
          : {
              codexManagedAccounts: keepA ? [acctA!] : [],
              activeCodexManagedAccountId: sel.host,
              activeCodexManagedAccountIdsByRuntime: sel
            }
      )
  }
}
