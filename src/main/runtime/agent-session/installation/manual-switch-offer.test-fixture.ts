import { ClaudeAccountService } from '../../../claude-accounts/service'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { Store } from '../../../persistence/loading-store/store'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  desktopSelection,
  HostAccountMutationQueue
} from '../../../providers/accounts/host-account-mutation-queue'
import {
  rig,
  setup,
  busy
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-manual-account-move.test-fixture'
import { HOST_TEST_SESSION as id } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import * as registry from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as moves from '../../../providers/accounts/manual-account-moves'
import { manualSwitch } from './manual-switch-offer'

export async function fixture(active = false, accountId: string | null = null) {
  const target = { provider: 'codex', accountId, version: 1 } as const
  const home = mkdtempSync(join(tmpdir(), 'move-selection-'))
  installFakeAppEnvironment({ getPath: () => home })
  const snapshot = await (active ? busy(false) : setup())
  const state = getDefaultPersistedState(home)
  state.settings.automaticAccountSwitching = false
  const account = {
    id: 'b',
    email: 'b@example.test',
    managedHomePath: home,
    providerAccountId: 'team',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
  state.settings.codexManagedAccounts = [account]
  const store = new Store({ serializedState: JSON.stringify(state) })
  const runtime = new OrcaRuntimeService(store)
  const queue = new HostAccountMutationQueue('codex', store)
  const rt = runtime.parts.usageLimits.getAutomaticSwitchRuntime()
  rt.adapters.get('codex')!.idle = queue.idle
  vi.spyOn(rt, 'canNameCodex').mockReturnValue(true)
  vi.spyOn(registry, 'getStructuredAgentSessionHost').mockReturnValue(rig.host)
  vi.spyOn(moves, 'manualAccountMovesEnabled').mockReturnValue(true)
  await rig.store.setSessionTabVisibility(id, true)
  const select = (accountId: string | null) =>
    desktopSelection(
      queue.person(async () => {
        store.updateSettings({
          activeCodexManagedAccountId: accountId,
          activeCodexManagedAccountIdsByRuntime: { host: accountId, wsl: {} }
        })
        return {}
      }, 'select'),
      accountId,
      'desktop'
    )
  const list = (manualSwitchId: string, accountId = target.accountId) =>
    manualSwitch(runtime, 'desktop', { ...target, accountId, manualSwitchId })
  const answer = (offerId: string, owner = 'desktop') =>
    manualSwitch(runtime, owner, { ...target, offerId })
  return { queue, select, list, answer, snapshot, home, runtime, store, account }
}

export function holdOtherMoves(id: string) {
  const get = rig.store.getRecord.bind(rig.store)
  const record = get(id)!
  const others = Array.from({ length: 11 }, (_, i) => `idle-${i}`)
  vi.spyOn(rig.store, 'listVisibleSessionIds').mockReturnValue([...others, id])
  vi.spyOn(rig.store, 'isSessionTabVisible').mockReturnValue(true)
  vi.spyOn(rig.store, 'getRecord').mockImplementation((key) =>
    others.includes(key)
      ? {
          ...record,
          sessionId: key,
          lease: { ...record.lease, claimStatus: 'released', ownerProcess: null }
        }
      : get(key)
  )
  const gate = Promise.withResolvers<void>()
  const move = rig.host.moveAccount
  const moved: string[] = []
  vi.spyOn(rig.host, 'moveAccount').mockImplementation(async (input) => {
    if (input.record.sessionId === id) {
      return move(input)
    }
    moved.push(input.record.sessionId)
    await gate.promise
    return { outcome: 'assigned' }
  })
  return { gate, moved, others }
}

export function claudeService(store: Store, home: string) {
  const folder = join(home, 'a')
  mkdirSync(folder)
  const email = 'a@example.test'
  store.updateSettings({
    claudeManagedAccounts: [
      {
        id: 'a',
        email,
        managedAuthPath: folder,
        authMethod: 'subscription-oauth',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ]
  })
  writeFileSync(claudeStateFile(folder), JSON.stringify({ oauthAccount: { emailAddress: email } }))
  writeFileSync(
    join(folder, '.credentials.json'),
    JSON.stringify({
      claudeAiOauth: {
        accessToken: 'x',
        refreshToken: 'y',
        expiresAt: Number.MAX_SAFE_INTEGER,
        scopes: ['user:inference'],
        subscriptionType: 'max'
      }
    })
  )
  return new ClaudeAccountService(
    store,
    {
      evictInactiveClaudeCache: vi.fn(),
      refreshForClaudeAccountChange: async () => createEmptyRateLimitState()
    },
    {
      router: {
        accountHome: () => folder,
        userConfigDir: () => home,
        systemDefaultHome: () => home,
        copiedLoginIntoSystemDefault: () => false,
        copiedLoginIntoSystemDefaultAsync: async () => false,
        coveredBySystemDefault: () => false,
        userHome: home,
        systemDefaultLoginAsync: async () => null
      },
      syncForCurrentSelection: vi.fn(),
      publishAll: vi.fn(),
      prepareAccountFolder: vi.fn(),
      removeAccountFolder: vi.fn(),
      getRuntimeConfigDir: () => home
    }
  )
}
