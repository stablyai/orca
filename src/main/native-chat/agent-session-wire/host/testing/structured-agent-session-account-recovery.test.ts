import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { indexAccountUsageObservations } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeStateFile } from '../../../../claude-accounts/sign-in/claude-account-folder'
import { resolveNextAccount } from '../../../../providers/accounts/next-account-resolution'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const HOUR = 60 * 60_000

it('reads the first reachable signed-in subscription in saved order from a chat stopped at quota', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-account-recovery-'))
  const settings = getDefaultSettings(root)
  const ids = ['current', 'signed-out', 'blocked', 'spent', 'room', 'unknown']
  settings.claudeManagedAccounts = ids.map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: NOW,
    lastAuthenticatedAt: NOW,
    updatedAt: NOW
  }))
  settings.providerAccountOrder = { claude: ids }
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  const home = router.accountHome('current')
  const projects = join(home, 'projects')
  const readings = new Map<string, ProviderRateLimits>()
  const reading = (
    accountId: string,
    usedPercent: number,
    resetsAt: number
  ): ProviderRateLimits => ({
    provider: 'claude',
    session: { usedPercent, resetsAt, windowMinutes: 300, resetDescription: null },
    weekly: null,
    fableWeekly: {
      usedPercent: 100,
      resetsAt: NOW + 6 * HOUR,
      windowMinutes: 10080,
      resetDescription: null
    },
    extraUsage: {
      enabled: true,
      unit: 'credits',
      balance: 5,
      unlimited: false,
      disabledReason: null,
      resetsAt: null
    },
    updatedAt: NOW,
    error: null,
    status: 'ok',
    usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
  })
  let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>> | undefined
  try {
    for (const id of ids) {
      const account = router.accountHome(id)
      await mkdir(account, { recursive: true })
      if (id !== 'signed-out') {
        await writeFile(
          claudeStateFile(account, root),
          JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
        )
      }
      await (id === 'current' || id === 'blocked'
        ? mkdir(join(account, 'projects', 'fixture'), { recursive: true })
        : symlink(projects, join(account, 'projects'), 'junction'))
    }
    await writeFile(join(projects, 'fixture', `${THREAD}.jsonl`), '{}\n')
    installClaudeProfileRouter(router)
    readings.set('spent', reading('spent', 100, NOW + HOUR))
    readings.set('room', reading('room', 40, NOW + 3 * HOUR))
    rig = await createQueuedMessageTestRig({
      agent: 'claude',
      readOptions: async () => ({ models: [], current: {} }),
      attach: { accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: home } },
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        readAccountRecovery: (input) =>
          resolveNextAccount(input, {
            settings: () => settings,
            rateLimits: {
              cachedAccountUsage: () =>
                indexAccountUsageObservations(
                  null,
                  [...readings].map(([accountId, rateLimits]) => ({ accountId, rateLimits }))
                )
            },
            now: NOW
          })
      }
    })
    const { host, store } = rig
    const { journal } = await host.conversation(SESSION)
    expect((await host.readOptions(SESSION)).accountRecovery).toBeUndefined()
    await appendUsageLimitedTurn(journal, {
      fence: store.getRecord(SESSION)!.lease.runtimeFence,
      resetsAt: NOW + 2 * HOUR
    })

    expect((await host.readOptions(SESSION)).accountRecovery).toMatchObject({
      kind: 'account',
      id: 'room',
      nextSpent: { id: 'spent', resetsAt: NOW + HOUR }
    })
    settings.providerAccountOrder = { claude: ['unknown', ...ids] }
    expect((await host.readOptions(SESSION)).accountRecovery).toMatchObject({
      kind: 'account',
      id: 'unknown'
    })

    readings.set('room', reading('room', 100, NOW + 3 * HOUR))
    readings.set('unknown', reading('unknown', 100, NOW + 4 * HOUR))
    expect((await host.readOptions(SESSION)).accountRecovery).toMatchObject({
      kind: 'all-spent',
      firstBack: NOW + HOUR,
      nextSpent: { id: 'unknown', resetsAt: NOW + 4 * HOUR }
    })
    settings.claudeManagedAccounts = settings.claudeManagedAccounts.slice(0, 3)
    expect((await host.readOptions(SESSION)).accountRecovery).toMatchObject({ kind: 'blocked' })
    settings.claudeManagedAccounts = settings.claudeManagedAccounts.slice(0, 2)
    expect((await host.readOptions(SESSION)).accountRecovery).toMatchObject({
      kind: 'none',
      currentLabel: 'current@example.test'
    })
  } finally {
    await rig?.dispose()
    installClaudeProfileRouter(undefined)
    await rm(root, { recursive: true, force: true })
  }
})
