import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { automaticAccountSwitchAfter } from '../../../../../shared/settings/host-owned-settings'
import { usageLimitAccountSources } from '../../../../runtime/agent-session/installation/usage-limit-account-usage'
import { recordManagedSourceCooldowns } from '../../../../providers/accounts/automatic-switch-source-recording'
import { HostAccountMutationQueue } from '../../../../providers/accounts/host-account-mutation-queue'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'
import { expect, it, vi } from 'vitest'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60 * 60_000

const claudeHome = (id: string) => ({
  variable: 'CLAUDE_CONFIG_DIR' as const,
  path: `/tmp/orca-bchat-${id}`
})

it.each([
  'mixed-batch',
  'mixed-late',
  'mixed-missing-history',
  'good-first',
  'broken-first',
  'during',
  'after',
  'restart',
  'return',
  'retarget',
  'manual'
] as const)('checks only a newly limited sibling on the current account (%s)', async (mode) => {
  const source = mode === 'return' ? 'account-b' : 'account-a'
  let target = source
  let settings = getDefaultSettings('/tmp')
  settings.automaticAccountSwitching = true
  const updateSettings = (patch: Partial<typeof settings>) => {
    settings = { ...settings, ...patch }
  }
  const getSettings = () => settings
  const { accountWitness } = usageLimitAccountSources({
    settings: getSettings,
    rateLimits: () => null,
    shellEnvironment: async () => ({}),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({})
  })
  const floor = () => automaticAccountSwitchAfter(settings, 'claude')
  const accounts = [source].map((id) => ({
    id,
    email: id,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1,
    managedAuthPath: '',
    authMethod: 'subscription-oauth' as const
  }))
  let enabled = false
  const good = mode === 'broken-first' ? 'session-second' : SESSION
  const broken = good === SESSION ? 'session-second' : SESSION
  const mixed = mode.startsWith('mixed')
  const checks: string[] = []
  const flight = Promise.withResolvers<void>()
  const checking = Promise.withResolvers<void>()
  const adapter: AutomaticSwitchAdapter = {
    provider: 'claude',
    label: 'Claude',
    after: floor,
    idle: () => true,
    stateKey: () => '',
    historyTarget: () => target,
    switch: async ({ cuts, isCurrent, commitAtCut }) => {
      if (mixed) {
        const sonnet = cuts.find((c) => c.id === good)
        const fable = cuts.find((c) => c.id === broken)
        const reasons = fable ? [{ cut: fable, reason: 'all-cooling-down' as const }] : []
        if (target === source && sonnet) {
          return commitAtCut(sonnet, async () => {
            target = 'account-b'
            return { ...sonnet, handled: [sonnet], movedTo: target, skippedReasons: reasons }
          })
        }
        return fable?.blockedFollowTarget === target ? { reasons } : undefined
      }
      if (mode === 'during' && target === source) {
        return { reasons: [], deferred: cuts, settled: flight.promise }
      }
      await recordManagedSourceCooldowns('claude', cuts, floor(), NOW + 10, accounts, isCurrent, {
        settings: getSettings,
        saveState: updateSettings
      })
      return undefined
    },
    canFollow: async (entry, current) => {
      checks.push(entry.id + target)
      if (mode === 'retarget' && target === 'account-b') {
        checking.resolve()
        await flight.promise
      }
      return current() && (entry.id === good || mode === 'mixed-late')
    }
  }
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    attach: { accountHome: claudeHome(source) },
    acquiredAccountHome: () => claudeHome(target),
    accountKey: () => target,
    hostDeps: { launchAccountHome: async () => claudeHome(target) },
    now: () => NOW + 10,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => enabled,
      isAutomaticAccountSwitchingOn: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountWitness: () => target + accountWitness('claude'),
      usableStartAccount: (record) =>
        mixed && record.sessionId === broken ? null : { label: target },
      automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        ['claude', adapter]
      ])
    }
  })
  try {
    const { host, store } = rig
    const ids = mode === 'after' ? [SESSION] : [SESSION, 'session-second']
    if (mode !== 'after') {
      await host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          provider: 'claude',
          agent: 'claude',
          providerHandle: { kind: 'claude', sessionId: 'second-thread', leafUuid: null },
          accountHome: claudeHome(source),
          envelope: {
            sessionId: 'session-second',
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          }
        })
      )
    }
    for (const id of ids) {
      await host.setSessionTabVisibility(id, true)
      await eventually(() => expect(store.getRecord(id)?.launchedAccount?.accountId).toBe(source))
    }
    if (mode !== 'during' && mode !== 'mixed-batch') {
      target = source === 'account-a' ? 'account-b' : 'account-a'
    }
    let userItemId: string | undefined
    if (mode === 'after') {
      const sent = rig.send('Stay on the original account')
      expect(await sent.result).toMatchObject({ ok: true })
      await eventually(() => expect(rig.dispatch.mock.calls).toHaveLength(1))
      await rig.settleAccepted(sent.id, '1')
      await eventually(async () =>
        expect((await rig.submission(sent.id))?.dispatchState).toBe('accepted')
      )
      userItemId = agentJournalSubmissionKey(sent.id)
      expect(store.getRecord(SESSION)?.launchedAccount?.accountId).toBe(source)
    }
    for (const id of ids) {
      await appendUsageLimitedTurn((await host.conversation(id)).journal, {
        resetsAt: RESET,
        ...(userItemId && id === SESSION ? { userItemId, name: 'turn-1' } : {}),
        fence: store.getRecord(id)!.lease.runtimeFence
      })
    }
    if (mode === 'manual') {
      updateSettings({
        activeClaudeManagedAccountIdsByRuntime: { host: target, wsl: {} },
        accountCooldowns: { claude: { [target]: RESET } }
      })
      const queue = new HostAccountMutationQueue('claude', { getSettings, updateSettings })
      const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
      try {
        await queue.person(async () => {}, { clearSelectedCooldownForAccountId: target })
      } finally {
        clock.mockRestore()
      }
      expect(settings.accountCooldowns?.claude).toEqual({})
      expect(floor()).toBe(NOW)
    }
    if (mode === 'restart') {
      await rig.restartHostProcess()
    }
    enabled = true
    if (mixed) {
      const turnItemId = agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
      const verdict = host.usageLimitContinue.awaitLimitSwitch(broken, turnItemId)
      await host.usageLimitContinue.tick()
      expect(await verdict).toBe('stays')
      const reason = host.usageLimitContinue.exhaustionReason(broken, {
        turnItemId,
        resetsAt: RESET,
        chain: 0
      })
      if (mode === 'mixed-missing-history') {
        expect(reason).toBeUndefined()
        await host.usageLimitContinue.tick()
        const snapshot = await readTestJournalSnapshot((await host.conversation(broken)).journal)
        expect(
          snapshot.items.filter(({ body }) => body.kind === 'status' && body.tone === 'notice')
        ).toHaveLength(1)
        expect(rig.dispatch.mock.calls.some(([c]) => c.sessionId === broken)).toBe(false)
      } else {
        expect(reason).toBe(
          'All saved Claude accounts are out of usage. This chat will continue once one resets.'
        )
      }
      expect(target).toBe('account-b')
      return
    }
    const verdict =
      mode === 'return'
        ? rig.host.usageLimitContinue.awaitLimitSwitch(
            good,
            agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
          )
        : undefined
    await rig.host.usageLimitContinue.tick()
    if (mode === 'manual') {
      await rig.host.usageLimitContinue.tick()
      expect(checks).toEqual([])
      expect(rig.dispatch.mock.calls).toHaveLength(0)
      return
    }
    if (mode === 'during') {
      target = 'account-b'
      flight.resolve()
    }
    if (mode === 'retarget') {
      await checking.promise
      target = 'account-c'
      flight.resolve()
    }
    await eventually(() => {
      if (rig.host.collaboratorsForTests().sessions.get(good)?.child?.phase === 'starting') {
        rig.proveOpen()
      }
      expect(rig.dispatch.mock.calls.map(([call]) => call.sessionId)).toEqual(
        mode === 'after' ? [SESSION, good] : [good]
      )
    })
    await rig.host.usageLimitContinue.tick()
    if (mode === 'after') {
      expect(checks).toEqual([good + target])
      expect(store.getRecord(good)?.launchedAccount?.accountId).toBe(target)
      return
    }
    expect(settings.accountCooldowns?.claude).toEqual({ [source]: RESET })
    if (verdict) {
      expect(await verdict).toBe('moved')
    }
    expect(checks.filter((x) => x.endsWith(target)).sort()).toEqual(
      [good + target, broken + target].sort()
    )
    expect(store.getRecord(good)?.launchedAccount?.accountId).toBe(target)
    const snapshot = await readTestJournalSnapshot((await rig.host.conversation(broken)).journal)
    expect(
      snapshot.items.filter(({ body }) => body.kind === 'status' && body.tone === 'notice')
    ).toHaveLength(1)
  } finally {
    flight.resolve()
    await rig.dispose()
  }
})
