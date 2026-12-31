import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { eraseRpcMethods } from '../../core'
import { ACCOUNT_METHODS } from './accounts'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-account-soft-cap-rpc-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

describe('accounts soft-cap & pause RPC methods', () => {
  it('reads, sets, updates, clears soft caps and pauses accounts while rejecting invalid caps and mobile/plugin callers', async () => {
    const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
    const runtime = new OrcaRuntimeService(store)
    const dispatcher = new RpcDispatcher({ runtime, methods: eraseRpcMethods(ACCOUNT_METHODS) })
    const dispatch = (
      method: string,
      params: unknown,
      options?: Parameters<RpcDispatcher['dispatch']>[1]
    ) => dispatcher.dispatch({ id: 'req', authToken: 'test', method, params }, options)

    await expect(dispatch('accounts.getSoftUsageCaps', {})).resolves.toMatchObject({
      ok: true,
      result: { softUsageCaps: {}, pausedAccounts: {} }
    })

    await expect(
      dispatch('accounts.setSoftUsageCap', {
        provider: 'codex',
        accountId: 'acc-1',
        sessionPercent: 30
      })
    ).resolves.toMatchObject({
      ok: true,
      result: {
        provider: 'codex',
        accountId: 'acc-1',
        cap: { sessionPercent: 30 },
        softUsageCaps: { codex: { 'acc-1': { sessionPercent: 30 } } }
      }
    })

    // Adding weeklyPercent preserves existing sessionPercent.
    await expect(
      dispatch('accounts.setSoftUsageCap', {
        provider: 'codex',
        accountId: 'acc-1',
        weeklyPercent: 55
      })
    ).resolves.toMatchObject({
      ok: true,
      result: {
        cap: { sessionPercent: 30, weeklyPercent: 55 }
      }
    })

    // Invalid percentages are rejected cleanly.
    for (const bad of [0, -5, 100, 105, 12.5]) {
      await expect(
        dispatch('accounts.setSoftUsageCap', {
          provider: 'codex',
          accountId: 'acc-1',
          sessionPercent: bad
        })
      ).resolves.toMatchObject({ ok: false })
    }

    // Mobile, plugin, and paired CLI agent callers are blocked from mutating caps or paused state.
    await expect(
      dispatch(
        'accounts.setSoftUsageCap',
        { provider: 'codex', accountId: 'acc-1', sessionPercent: 40 },
        {
          callerScope: { kind: 'runtime-paired', grants: [] },
          pairedDeviceId: 'desktop-1',
          plugin: { key: 'ext', name: 'Ext' }
        }
      )
    ).resolves.toMatchObject({ ok: false })

    await expect(
      dispatch(
        'accounts.setSoftUsageCap',
        { provider: 'codex', accountId: 'acc-1', sessionPercent: 40 },
        {
          clientKind: 'runtime',
          caller: { kind: 'paired-device', deviceId: 'dev-1', agent: true },
          callerScope: { kind: 'runtime-paired', grants: [] },
          pairedDeviceId: 'dev-1'
        }
      )
    ).resolves.toMatchObject({ ok: false })

    await expect(
      dispatch(
        'accounts.setPaused',
        { provider: 'codex', accountId: 'acc-1', paused: true },
        {
          clientKind: 'runtime',
          caller: { kind: 'paired-device', deviceId: 'dev-1', agent: true },
          callerScope: { kind: 'runtime-paired', grants: [] },
          pairedDeviceId: 'dev-1'
        }
      )
    ).resolves.toMatchObject({ ok: false })

    // Paired desktop human callers remain allowed to update soft caps.
    await expect(
      dispatch(
        'accounts.setSoftUsageCap',
        { provider: 'codex', accountId: 'acc-1', sessionPercent: 40 },
        {
          clientKind: 'runtime',
          caller: { kind: 'paired-device', deviceId: 'desktop-1' },
          callerScope: { kind: 'runtime-paired', grants: [] },
          pairedDeviceId: 'desktop-1'
        }
      )
    ).resolves.toMatchObject({
      ok: true,
      result: { cap: { sessionPercent: 40, weeklyPercent: 55 } }
    })

    // Clear removes the cap completely.
    await expect(
      dispatch('accounts.setSoftUsageCap', {
        provider: 'codex',
        accountId: 'acc-1',
        clear: true
      })
    ).resolves.toMatchObject({
      ok: true,
      result: { cap: null, softUsageCaps: {} }
    })

    // Unsupported providers (opencode/devin/muse) are rejected by accounts.setSoftUsageCap
    // while accounts.setPaused continues to accept all 6 automatic-switch providers.
    for (const unsupported of ['opencode', 'devin', 'muse']) {
      await expect(
        dispatch('accounts.setSoftUsageCap', {
          provider: unsupported,
          accountId: 'acc-1',
          sessionPercent: 30
        })
      ).resolves.toMatchObject({ ok: false })
    }
    await expect(
      dispatch('accounts.setPaused', { provider: 'opencode', accountId: 'oc-1', paused: true })
    ).resolves.toMatchObject({
      ok: true,
      result: { paused: true, pausedAccounts: { opencode: ['oc-1'] } }
    })

    // Pause and unpause round-trip cleanly.
    await expect(
      dispatch('accounts.setPaused', { provider: 'codex', accountId: 'acc-1', paused: true })
    ).resolves.toMatchObject({
      ok: true,
      result: { paused: true, pausedAccounts: { codex: ['acc-1'] } }
    })
    await expect(
      dispatch('accounts.setPaused', { provider: 'codex', accountId: 'acc-1', paused: false })
    ).resolves.toMatchObject({
      ok: true,
      result: { paused: false, pausedAccounts: {} }
    })
  })
})
