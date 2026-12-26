import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  classifyPreparedCodexLaunchAccount,
  verifyCodexLaunchAccountBinding
} from '../../../../codex/structured/launch/codex-structured-launch-account'
import { mkdtempDisposableSync, mkdirSync, writeFileSync } from 'node:fs'
import * as environment from '../../../../../shared/app-lifecycle/app-environment'
import * as stateDb from '../../../../codex/history/index/codex-state-db-off-main'
import * as backfill from '../../../../rate-limits/providers/codex/codex-app-server-spawn'
import { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import { CodexUsageLimits } from '../../../../codex/structured/catalog/codex-usage-limits'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendFailedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

import { createFakeAppServerChild } from '../../../../rate-limits/providers/codex/codex-app-server-usage.test-fixture'
const RESET = NOW + 86_400_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})
it('waits for explicit permission even after a drop to zero, then hands off once without a new reset date', async () => {
  let clock = NOW
  const root = mkdtempDisposableSync(join(tmpdir(), 'usage-limit-'))
  const env = vi.spyOn(environment, 'getAppEnvironment').mockReturnValue({
    ...environment.getAppEnvironment(),
    getPath: () => root.path
  })
  const accountId = basename(root.path)
  const home = {
    variable: 'CODEX_HOME' as const,
    path: join(root.path, 'codex-accounts', accountId, 'home')
  }
  mkdirSync(home.path, { recursive: true })
  const email = 'user@example.test'
  const profile = Buffer.from(JSON.stringify({ email })).toString('base64url')
  writeFileSync(
    join(home.path, 'auth.json'),
    JSON.stringify({
      tokens: { account_id: 'test-provider', id_token: `fixture.${profile}.test` }
    })
  )

  writeFileSync(join(home.path, '.orca-managed-home'), accountId)
  const state = vi
    .spyOn(stateDb, 'readCodexStateDbBackfillPendingStateOffMain')
    .mockResolvedValue('not-pending')
  let raw: unknown
  const metadata = vi
    .spyOn(backfill, 'supplementBackendMetadata')
    .mockImplementation(async (reading) => reading)
  const backend = vi
    .spyOn(backfill, 'runCodexAppServerProbe')
    .mockImplementation(async (_, run) => {
      const child = createFakeAppServerChild(({ id, method }, send) => {
        if (id != null) {
          send(JSON.stringify({ id, result: method === 'account/rateLimits/read' ? raw : {} }))
        }
      })
      return run({
        child,
        codexCommand: 'synthetic',
        initTimeoutMs: 1000,
        rpcTimeoutMs: 1000,
        onSpawnError: () => {},
        terminate: async () => {
          child.kill()
        }
      })
    })
  const service = new RateLimitService()
  onTestFinished(() => {
    service.stop()
    metadata.mockRestore()
    backend.mockRestore()
    state.mockRestore()
    env.mockRestore()
    root.remove()
  })
  const slot = { accountId, runtime: 'host' as const, wslDistro: null }
  const settings = {
    nativeChatAutoContinueAfterUsageLimit: true,
    activeCodexManagedAccountId: slot.accountId,
    codexManagedAccounts: [
      {
        id: slot.accountId,
        email,
        providerAccountId: 'test-provider',
        workspaceAccountId: 'test-provider',
        managedHomePath: home.path,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ]
  }
  const model = 'gpt-5.5'
  const prepared = classifyPreparedCodexLaunchAccount(home, accountId, settings)
  const owner = verifyCodexLaunchAccountBinding(prepared, home.path).refill!
  expect(owner).toBeDefined()
  const target = { kind: 'ready' as const, codexHomePath: home.path, readingAccount: slot }
  service.setCodexHomePathResolver(() => target)
  const sources = usageLimitAccountSources({
    rateLimits: () => service,
    settings: () => settings,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({})
  })
  rig = await createQueuedMessageTestRig({
    restartable: true,
    now: () => clock,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    acquiredAccountHome: () => home,
    accountKey: () => slot.accountId,
    hostDeps: { launchAccountHome: async () => home },
    usageLimitAutoContinue: {
      isEnabled: () => settings.nativeChatAutoContinueAfterUsageLimit,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      ...sources
    }
  })
  const current = rig
  const { host, store } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const fields = { key: 'model' as const, value: model }
  await host.setOption(QUEUED_RIG_CALLER, {
    envelope: rig.envelope(fields, 'agentSession.setOption', hostTestOperationId()),
    ...fields
  })
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const reports = new CodexUsageLimits(
    () => NOW,
    false,
    () => ({ ...owner, model })
  )
  reports.observe('notification:account/rateLimits/updated', {
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: NOW / 1000 + 3600 },
      secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: RESET / 1000 }
    }
  })
  await appendFailedTurn(
    journal,
    {
      fence: store.getRecord(SESSION)!.lease.runtimeFence,
      name: 'limited'
    },
    reports.failure({ error: { codexErrorInfo: 'usageLimitExceeded' } })!
  )

  const pass = async (ordinaryUsageAllowed: boolean | null, usedPercent: number) => {
    clock += 60_000
    raw = {
      accountId: 'test-provider',
      ordinaryUsageAllowed,
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent, windowDurationMins: 300 },
        secondary: { usedPercent, windowDurationMins: 10_080, resetsAt: RESET / 1000 }
      }
    }
    const time = vi.spyOn(Date, 'now').mockReturnValue(clock)
    try {
      await service.refreshCodexForTarget()
    } finally {
      time.mockRestore()
    }
    await host.usageLimitContinue.tick()
    return (await journal.reads.pendingSubmissions()).map((row) => row.clientMessageId)
  }
  expect(await pass(false, 0)).toEqual([])
  expect(await pass(null, 1)).toEqual([])
  const continued = await pass(true, 72)
  expect(continued).toHaveLength(1)
  const [messageId] = continued
  await eventually(async () =>
    expect((await current.submission(messageId!))?.handedOverAt).toBeDefined()
  )
  expect(await pass(true, 72)).toEqual(continued)
})
