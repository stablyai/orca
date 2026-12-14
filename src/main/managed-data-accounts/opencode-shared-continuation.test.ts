import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'
import { setOpenCodeSharedStoreRunnerForTests } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { runOpenCodeSharedStoreOp } from '../foreign-sqlite-readers/readers/opencode-shared-store-ops'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import type { AutomaticAccountSwitchCut } from '../providers/accounts/automatic-switch-adapter'
import type { AccountSwitchSettings } from '../providers/accounts/automatic-switch-reason'
import { createManagedDataSwitchAdapter } from './automatic-managed-data-account-switch'
import { claimOpenCodeProfileProcess } from './opencode-account-runtime'
import { sharedOpenCodeDatabasePath } from './opencode-shared-store'
import { ManagedDataAccountService } from './service'
import {
  environmentForStructuredOpenCodeAccountHome,
  resolveStructuredOpenCodeAccountHome
} from '../opencode/accounts/opencode-structured-account-home'
import { sendUsageLimitContinue } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-send'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'
const NOW = 1_800_000_000_000
const RESET = NOW + 3_600_000

let root: string

beforeEach(() => {
  setOpenCodeSharedStoreRunnerForTests(runOpenCodeSharedStoreOp)
  root = mkdtempSync(join(tmpdir(), 'orca-oc-cont-'))
})

afterEach(() => {
  setOpenCodeSharedStoreRunnerForTests(undefined)
  rmSync(root, { recursive: true, force: true })
})

function seedSharedHarness(
  accounts: { id: string; label: string; integrations: string[]; credentialIds: string[] }[]
) {
  const dbPath = sharedOpenCodeDatabasePath(root)
  mkdirSync(join(root, 'opencode', 'shared', 'data', 'opencode'), { recursive: true })
  const db = new SyncDatabase(dbPath)
  db.exec(`CREATE TABLE credential (
    id TEXT PRIMARY KEY, integration_id TEXT NOT NULL, label TEXT, value TEXT NOT NULL,
    connector_id TEXT, method_id TEXT, active INTEGER NOT NULL DEFAULT 0,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL
  )`)
  const ins = db.prepare(
    `INSERT INTO credential VALUES (?, ?, ?, '{"type":"api","key":"sk-test"}', NULL, 'api', ?, 1, 1)`
  )
  accounts.forEach((a, idx) => {
    a.integrations.forEach((intId, i) =>
      ins.run(a.credentialIds[i], intId, a.label, idx === 0 ? 1 : 0)
    )
  })
  db.close()

  writeSecureFile(
    join(root, 'opencode', 'accounts.json'),
    JSON.stringify({
      accounts: accounts.map((a, i) => ({ ...a, createdAt: i })),
      activeAccountId: accounts[0].id
    })
  )
  const service = new ManagedDataAccountService(root)
  const state = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test settings fixture.
    settings: { automaticAccountSwitching: true } as AccountSwitchSettings,
    now: NOW
  }
  const adapter = createManagedDataSwitchAdapter('opencode', 'OpenCode', {
    settings: () => state.settings,
    saveState: (patch) => {
      state.settings = { ...state.settings, ...patch }
    },
    service: () => service,
    stateKey: (now, extra) => `${now}${extra}`,
    now: () => state.now
  })
  return { service, state, adapter }
}

function sharedCut(
  id: string,
  launchedAccountId: string,
  model = 'openai/gpt-5'
): AutomaticAccountSwitchCut {
  return {
    id,
    home: { kind: 'opencode', locator: { kind: 'shared' } },
    launchedAccountId,
    cut: { turnItemId: `turn-${id}`, turnEndedAt: NOW - 1000, resetsAt: RESET, chain: 0 },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal record shape for model lookup.
    record: { options: { model } } as unknown as AutomaticAccountSwitchCut['record']
  }
}

describe('shared OpenCode continuation and handover invariants', () => {
  it('moves shared chats to the next compatible account, skips incompatible ones, and lets late A refusals join B', async () => {
    const { service, adapter } = seedSharedHarness([
      { id: A, label: 'Account A', integrations: ['openai'], credentialIds: ['cred-a'] },
      { id: C, label: 'Account C', integrations: ['anthropic'], credentialIds: ['cred-c'] },
      { id: B, label: 'Account B', integrations: ['openai'], credentialIds: ['cred-b'] }
    ])

    const cut1 = sharedCut('chat-1', A, 'openai/gpt-5')
    const first = await adapter.switch({
      provider: 'opencode',
      hostId: 'local',
      cuts: [cut1],
      isCurrent: () => true,
      commitAtCut: async (_cut, run) => run()
    })

    expect(first && 'movedTo' in first ? first.movedFrom : undefined).toBe('Account A')
    expect(first && 'movedTo' in first ? first.movedTo : undefined).toBe('Account B')
    expect(first && 'handled' in first ? first.handled : undefined).toEqual([cut1])
    expect(service.list('opencode').activeAccountId).toBe(B)

    // Late refusal from another chat still running on A joins already-active B without rotating B.
    const lateCut = sharedCut('chat-2', A, 'openai/gpt-5')
    const joined = await adapter.switch({
      provider: 'opencode',
      hostId: 'local',
      cuts: [lateCut],
      isCurrent: () => true,
      commitAtCut: async (_cut, run) => run()
    })
    expect(joined && 'movedTo' in joined ? joined.movedFrom : undefined).toBe('Account A')
    expect(joined && 'movedTo' in joined ? joined.movedTo : undefined).toBe('Account B')
    expect(joined && 'handled' in joined ? joined.handled : undefined).toEqual([lateCut])
    expect(service.list('opencode').activeAccountId).toBe(B)

    // Shared locator resolves to shared and refuses resume when no shared account is selected.
    expect(resolveStructuredOpenCodeAccountHome({ managedAccounts: service })).toEqual({
      kind: 'opencode',
      locator: { kind: 'shared' }
    })
    await service.select('opencode', null)
    expect(() =>
      environmentForStructuredOpenCodeAccountHome(
        { kind: 'opencode', locator: { kind: 'shared' } },
        { managedAccounts: service, baseEnvironment: {} }
      )
    ).toThrow(/Select a saved OpenCode account/)
  })

  it('does not continue chats when continuation-after-limit is explicitly turned off', async () => {
    const { service, state, adapter } = seedSharedHarness([
      { id: A, label: 'Account A', integrations: ['openai'], credentialIds: ['cred-a'] },
      { id: B, label: 'Account B', integrations: ['openai'], credentialIds: ['cred-b'] }
    ])
    state.settings = {
      ...state.settings,
      nativeChatAutoContinueAfterUsageLimit: false
    }

    const cut1 = sharedCut('chat-off', A, 'openai/gpt-5')
    const result = await adapter.switch({
      provider: 'opencode',
      hostId: 'local',
      cuts: [cut1],
      isCurrent: () => true,
      commitAtCut: async (_cut, run) => run()
    })

    expect(service.list('opencode').activeAccountId).toBe(B)
    expect(result && 'handled' in result ? result.handled : undefined).toBeUndefined()
    expect(result && 'reasons' in result ? result.reasons : undefined).toEqual([
      { cut: cut1, reason: 'stays-on-profile', profiles: { from: 'Account A', to: 'Account B' } }
    ])
  })

  it('defers onAccepted until confirmContinuation succeeds and reports failure on refusal', async () => {
    let resolveConfirm!: (value: boolean) => void
    const onAccepted = vi.fn()
    const onTerminalFailure = vi.fn()
    const binding = { runtimeFence: 'rf-1', launchFence: 'lf-1' }
    const holds = {
      bindingHolds: () => true,
      attributionBinding: () => binding,
      attribute: async () => undefined,
      ready: () => true,
      withSwitchReset: (_id: string, cut: unknown) => cut,
      moveBlocked: async () => false
    }
    const baseArgs = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double for sendUsageLimitContinue.
      holds: holds as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double for sendUsageLimitContinue.
      cold: { read: async () => null } as never,
      attempts: new Map(),
      eligible: (_id: string, _cut: unknown): _cut is never => true,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal cut fixture.
      cut: { turnItemId: 'turn-1', turnEndedAt: NOW - 1000, resetsAt: RESET } as never
    }

    await sendUsageLimitContinue({
      ...baseArgs,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal deps fixture for sendUsageLimitContinue.
      deps: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host fixture.
        host: {} as never,
        now: () => NOW,
        publish: () => undefined,
        send: async () => ({ ok: true as const }),
        confirmContinuation: () =>
          new Promise<boolean>((resolve) => {
            resolveConfirm = resolve
          })
      } as never,
      id: 'chat-handover',
      onAccepted,
      onTerminalFailure
    })

    // Must not mark moved/accepted on journal send.ok alone.
    expect(onAccepted).not.toHaveBeenCalled()
    expect(onTerminalFailure).not.toHaveBeenCalled()

    resolveConfirm(false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onAccepted).not.toHaveBeenCalled()
    expect(onTerminalFailure).toHaveBeenCalledWith('failed')
    expect(baseArgs.attempts.get('chat-handover')?.unconfirmed).toBe(true)

    const onAcceptedOk = vi.fn()
    await sendUsageLimitContinue({
      ...baseArgs,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal deps fixture for sendUsageLimitContinue.
      deps: {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host fixture.
        host: {} as never,
        now: () => NOW,
        publish: () => undefined,
        send: async () => ({ ok: true as const }),
        confirmContinuation: async () => true
      } as never,
      id: 'chat-handover-ok',
      onAccepted: onAcceptedOk
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onAcceptedOk).toHaveBeenCalledTimes(1)
  })

  it('prevents simultaneous legacy and shared processes for the same OpenCode profile', () => {
    const releaseShared = claimOpenCodeProfileProcess(A, 'shared')
    expect(() => claimOpenCodeProfileProcess(A, 'legacy')).toThrow(/already active in shared mode/)
    releaseShared()

    const releaseLegacy = claimOpenCodeProfileProcess(A, 'legacy')
    expect(() => claimOpenCodeProfileProcess(A, 'shared')).toThrow(/already active in legacy mode/)
    releaseLegacy()
  })
})
