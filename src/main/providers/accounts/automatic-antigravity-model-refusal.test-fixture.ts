import {
  type ModelRefusalScenario,
  createAgyHarness,
  tracked,
  expectModelRecoveryTelemetry
} from './automatic-antigravity-account-switch.test-support'
import { expect, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { restoreReplacementModel } from '../../acp/options/acp-new-session-model'
import { applyAcpSessionOption } from '../../acp/options/acp-session-option-write'
import { AcpStructuredOptions } from '../../acp/options/acp-structured-options'
import { acpStructuredAgentDefinition } from '../../acp/session/acp-structured-agent-definitions'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import { readTestJournalSnapshot } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import {
  hostTestAttachParams,
  hostTestOperationId,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { claudeAndCodexDeclared } from '../../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import { onwardAdapterMethods } from './automatic-switch-onward'
import { agyModelRefusalRecorder, clearAgyModelRefusals } from './automatic-switch-source-recording'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { DESTINATION, RESET } from './automatic-antigravity-account-switch.test-fixture'

const MODEL = 'gemini-4-neon-high'
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
type ReplacementInput = Parameters<typeof restoreReplacementModel>[0]

function failReplacementModelOnB(mode: 'missing' | 'timeout', inherited: boolean) {
  const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
  const other = { modelId: 'other-model', name: 'Other' }
  const availableModels = mode === 'timeout' ? [other, { modelId: MODEL, name: MODEL }] : [other]
  options.adoptSession({ models: { currentModelId: other.modelId, availableModels } }, 'new')
  const signal = new AbortController().signal
  const never = () => new Promise<never>(() => {})
  const connection = { exited: false, closed: false, setModel: never, setConfigOption: never }
  return restoreReplacementModel(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restoreReplacementModel only reads spec, resume, intendedOptions, and connection exited/closed.
      launch: {
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        resume: { cursor: JSON.stringify({ v: 1, auth: 'agy-login', model: MODEL }) }
      } as unknown as ReplacementInput['launch'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restoreReplacementModel only reads exited and closed on connection.
      connection: connection as unknown as ReplacementInput['connection'],
      options,
      acquire: { options: inherited ? {} : { model: MODEL } },
      deps: {},
      signal
    },
    ANTIGRAVITY_LAUNCH_SPEC.conversationBackend,
    (key, value) =>
      applyAcpSessionOption(
        { spec: ANTIGRAVITY_LAUNCH_SPEC, connection, options },
        { key, value },
        { agent: ANTIGRAVITY_LAUNCH_SPEC.agent, timeoutMs: 10, signal }
      )
  )
}

export async function runModelRefusalFallback(scenario: ModelRefusalScenario, inherited = false) {
  let [now, vaultReads, prepareFired] = [NOW, 0, false]
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  const waiting = ['ten', 'a-first', 'b-first', 'restart', 'worker', 'mail', 'manual'].includes(
    scenario
  )
  const background = scenario === 'worker' || scenario === 'mail'
  let seeded = scenario !== 'ten'
  const launched = new Map<string, string | undefined>()
  const refusedSessions = new Set<string>()
  let refusals = 0
  const cutReset =
    waiting || scenario === 'twice' || scenario === 'long-quota'
      ? NOW + (scenario === 'b-first' ? 4 : 2) * HOUR
      : scenario === 'reset-during-prepare'
        ? NOW + 5_000
        : RESET
  const h = await createAgyHarness({
    now: () => now,
    onVaultRead: () => void (vaultReads += 1),
    onFlushState: () => {
      if (
        scenario === 'reset-during-prepare' &&
        !prepareFired &&
        h.vault().selectedAccountId === 'b'
      ) {
        prepareFired = true
        now = cutReset + 100
      }
    },
    onSwitched: () => AGY_HOST_SELECTION.note(h.vault())
  })
  AGY_HOST_SELECTION.note(h.vault())
  if (waiting) {
    h.settings().accountCooldowns = {
      antigravity: { 'v1:m:b:a.gemini': NOW + (scenario === 'b-first' ? 2 : 4) * HOUR }
    }
  }
  const { home } = await h.makeCut(THREAD, 'a', MODEL)

  const baseAgents = claudeAndCodexDeclared()
  const agents = new StructuredAgentRegistry([
    ...baseAgents.registrations(),
    {
      definition: acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC),
      adapter: baseAgents.registration('codex')!.adapter
    }
  ])
  const selectedId = () => h.vault().selectedAccountId ?? undefined
  const delivered: {
    session: string
    id: string
    account: string | undefined
    model: string | undefined
  }[] = []
  const adapter: AutomaticSwitchAdapter = {
    provider: 'antigravity',
    label: 'Antigravity',
    after: () => (seeded ? automaticAccountSwitchAfter(h.settings(), 'antigravity') : Infinity),
    idle: () => true,
    stateKey: () => selectedId() ?? '',
    targetHold: switchTargetHold('antigravity', h.settings, () => h.rateLimits),
    recordModelRefusal: agyModelRefusalRecorder(h.settings, (patch) =>
      Object.assign(h.settings(), patch)
    ),
    ...onwardAdapterMethods('antigravity', h.settings, selectedId),
    switch: (request) => h.switchRequest(request, now)
  }
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    reportsModel: MODEL,
    accountKey: () => selectedId() ?? '',
    acquiredAccountHome: () => home,
    now: () => now,
    attach: {
      agent: 'antigravity',
      provider: 'antigravity',
      accountHome: home,
      options: inherited ? {} : { model: MODEL },
      providerHandle: undefined
    },
    hostDeps: { agents, launchAccountHome: async () => home },
    wrapAdapter: (scripted) => ({
      ...scripted,
      usageLimitWork: () => (selectedId() === 'b' ? { command: true, schedule: false } : undefined),
      acquire: async (input) => {
        const res = {
          ...(await scripted.acquire(input)),
          acquisitionGeneration: `generation-${input.fence}`
        }
        launched.set(input.identity.sessionId, res.accountKey)
        const cursor = JSON.stringify({ v: 1, auth: 'agy-login', model: MODEL })
        return res.link
          ? { ...res, link: { ...res.link, handle: { ...res.link.handle, resumeCursor: cursor } } }
          : res
      },
      open: async (input) => {
        const account = launched.get(input.sessionId)
        if (account === (waiting ? 'c' : 'b') || (scenario === 'twice' && account === 'c')) {
          refusedSessions.add(input.sessionId)
          refusals++
          const mode = scenario === 'unconfirmed-refusal' ? 'timeout' : 'missing'
          await failReplacementModelOnB(mode, inherited)
        }
        return scripted.open(input)
      },
      dispatch: async (input) => {
        delivered.push({
          session: input.sessionId,
          id: input.clientMessageId,
          account: launched.get(input.sessionId),
          model: input.executionOptions?.model
        })
        return scripted.dispatch(input)
      }
    }),
    usageLimitAutoContinue: {
      accountWitness: () => selectedId() ?? '',
      launchAccountId: () => selectedId(),
      isAccountSwitchingEnabled: () => true,
      isEnabled: () => seeded,
      isAutomaticAccountSwitchingOn: () => h.settings().automaticAccountSwitching === true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      automaticSwitchAdapters: new Map([['antigravity', adapter]])
    }
  })
  try {
    const { host, store } = rig
    await eventually(() =>
      expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    if (background) {
      await store.setSessionTabVisibility(SESSION, false, undefined, { background: true })
      expect(store.isSessionInBackground(SESSION)).toBe(true)
    } else {
      await host.tabs.setSessionTabVisibility(SESSION, true)
    }
    const { journal } = await host.conversation(SESSION)
    const appendLimit = async (sessionId: string) => {
      const { journal } = await host.conversation(sessionId)
      const fence = store.getRecord(sessionId)!.lease.runtimeFence
      const turn = {
        provider: 'legacy' as const,
        agent: 'antigravity',
        sessionId,
        recordId: 'turn-1'
      }
      const turnItemId = agentJournalItemKey(turn)
      now += 10
      await journal.appendItem(
        turn,
        {
          kind: 'turn',
          turnId: 'turn-1',
          providerTurnId: 'turn-1',
          state: 'completed',
          outcome: 'failure',
          startedAt: NOW,
          completedAt: NOW + 1
        },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'turn-1-limit' },
        {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: cutReset } }),
            { surface: 'row' }
          )
        },
        { fence, turnScope: { kind: 'turn', turnItemId } }
      )

      return turn
    }
    const ids = [SESSION]
    if (scenario === 'ten') {
      for (let i = 1; i < 10; i++) {
        const sessionId = `session-peer-${i}`
        const envelope = {
          sessionId,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        }
        const params = hostTestAttachParams(null, {
          envelope,
          provider: 'antigravity',
          agent: 'antigravity',
          accountHome: home,
          providerHandle: undefined,
          options: { model: MODEL }
        })
        expect(await host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
        await eventually(() =>
          expect(host.collaboratorsForTests().sessions.get(sessionId)?.child?.phase).toBe('ready')
        )
        await host.tabs.setSessionTabVisibility(sessionId, true)
        ids.push(sessionId)
      }
    }
    const turn = await appendLimit(SESSION)
    for (const id of ids.slice(1)) {
      await appendLimit(id)
    }
    // Wait for a full sweep rather than returning early while a background rerun is still running.
    let listVisible = vi.spyOn(store, 'listVisibleSessionIds')
    const tick = async (step = 100) => {
      now += step
      await eventually(async () => {
        const before = listVisible.mock.calls.length
        const pass = rig.host.usageLimitContinue.tick()
        const started = listVisible.mock.calls.length > before
        await pass
        expect(started).toBe(true)
      })
    }
    // An interrupted manual pick left the login on A, so its limit still permits a switch.
    if (seeded) {
      h.vault().pendingManualSelection = 'b'
    }
    seeded = true
    await tick(0)
    expect(h.vault().selectedAccountId).toBe(waiting ? 'c' : 'b')
    expect(h.vault().pendingManualSelection).toBeUndefined()
    vaultReads = 0
    // Wait for the rejected launch to reach the journal before advancing the clock.
    await tick()

    await eventually(async () =>
      expect(
        (await readTestJournalSnapshot(journal)).submissions.some(
          (s) => s.origin === 'host' && s.dispatchState === 'rejected'
        )
      ).toBe(true)
    )
    if (scenario !== 'unconfirmed-refusal') {
      await eventually(async () => {
        await tick(0)
        expect(selectedId()).toBe(waiting ? (scenario === 'b-first' ? 'b' : 'a') : 'c')
      })
    }
    if (scenario === 'ten') {
      await tick(60_000)
      const initialRefusals = refusals
      expect(refusedSessions.size).toBe(initialRefusals)
      await tick(HOUR)
      expect([selectedId(), delivered.length, refusals]).toEqual(['a', 0, initialRefusals])
      await tick(cutReset + 16_000 - now)
      await eventually(async () => {
        await tick(10_000)
        expect(delivered.map((d) => d.session).sort()).toEqual(ids.sort())
      })
      await tick()
      expect(delivered.map((d) => d.account)).toEqual(Array(10).fill('a'))
      expect(refusals).toBe(initialRefusals)
      return
    }
    const waitForSecondRefusal = async () => {
      await tick(16_000)
      await eventually(async () => {
        expect(refusals).toBe(2)
        expect(
          (await readTestJournalSnapshot(journal)).submissions.filter(
            (s) => s.dispatchState === 'rejected'
          )
        ).toHaveLength(2)
      })
    }
    if (scenario === 'twice') {
      await tick()
      await waitForSecondRefusal()
    }
    if (scenario === 'long-quota') {
      await tick()
      await tick()
      await eventually(() => expect(delivered).toHaveLength(1))
      const id = delivered[0].id
      await rig.settleAccepted(id, id)
      const current = store.getRecord(SESSION)!.lease.runtimeFence
      const second = { ...turn, recordId: 'later' }
      await journal.appendItem(
        second,
        {
          kind: 'turn',
          turnId: 'later',
          userItemId: agentJournalSubmissionKey(id),
          state: 'completed',
          outcome: 'failure',
          startedAt: now,
          completedAt: now + 1
        },
        { fence: current, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await journal.appendItem(
        { provider: 'orca', clientMessageId: 'later-limit' },
        {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact('usageLimitReached', {
              usageLimit: { resetsAt: NOW + 107 * HOUR }
            }),
            { surface: 'row' }
          )
        },
        { fence: current, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(second) } }
      )
      await tick()
      await tick()
      const state = await host.readUsageLimitContinue(SESSION)
      expect([selectedId(), state?.continueAt ?? state?.resetsAt]).toEqual(['a', cutReset])
      await tick(cutReset + 16_000 - now)
      await eventually(() => expect(delivered.map((d) => d.account)).toEqual(['c', 'a']))
      return
    }
    if (waiting || scenario === 'twice') {
      await eventually(() => expect(store.getRecord(SESSION)?.lease.claimStatus).toBe('released'))
      await eventually(async () => {
        await tick(0)
        expect(selectedId()).toBe(scenario === 'b-first' ? 'b' : 'a')
      })
      const account = scenario === 'b-first' ? 'b' : 'a'
      expect(selectedId()).toBe(account)
      if (scenario === 'restart') {
        host.usageLimitContinue.dispose()
        await rig.crashRestartHostFromDisk()
        listVisible = vi.spyOn(rig.store, 'listVisibleSessionIds')
      }
      let card: string | undefined
      if (scenario === 'mail') {
        const mail = await rig.send('waiting mail', 'queue-if-active', {
          internal: true,
          from: { kind: 'agent', senders: [], orchestration: null },
          fence: store.getRecord(SESSION)!.lease.runtimeFence
        }).result
        if (!mail.ok || !('queued' in mail.value)) {
          throw new Error('Expected held mail')
        }
        card = mail.value.queued.messageId
      }
      if (scenario === 'manual') {
        await h.service.selectAccount('c')
        AGY_HOST_SELECTION.note(h.vault())
        Object.assign(h.settings(), clearAgyModelRefusals(h.settings(), 'c'))
        expect(
          h.settings().accountCooldowns?.antigravity?.[`v1:m:c:a.model.${MODEL}`]
        ).toBeUndefined()
        await tick()
        await waitForSecondRefusal()
        await eventually(() => expect(store.getRecord(SESSION)?.lease.claimStatus).toBe('released'))
        await tick()
        expect(selectedId()).toBe('c')
        await h.service.selectAccount('a')
        AGY_HOST_SELECTION.note(h.vault())
      }
      const failed = scenario === 'twice' || scenario === 'manual' ? 2 : 1
      for (let minute = 1; minute < 120; minute += scenario === 'a-first' ? 1 : 30) {
        await tick(NOW + minute * 60_000 - now)
      }
      expect([refusals, delivered.length]).toEqual([failed, 0])
      if (card) {
        expect(await rig.handoff(card)).toBeUndefined()
      }
      await tick(NOW + 2 * HOUR + 16_000 - now)
      await eventually(() => expect(delivered).toHaveLength(1))
      await tick()
      await tick()
      if (card) {
        expect(await rig.handoff(card)).toBeUndefined()
      }
      expect([selectedId(), delivered.map((d) => d.account), refusals]).toEqual([
        account,
        [account],
        failed
      ])
      return
    }
    if (scenario === 'reset-during-prepare') {
      await tick()
      await tick()
      expect(prepareFired).toBe(true)
      await eventually(() => expect(delivered.map((d) => d.account)).toEqual(['c']))
      return
    }
    if (scenario === 'fallback-to-c') {
      await tick(0)
      expect(selectedId()).toBe('c')
      await tick()
      await eventually(() => expect(delivered).toHaveLength(1))
      await rig.settleAccepted(delivered[0].id, delivered[0].id)
      const events = () => tracked.filter((e) => e.event === 'automatic_account_switch_continued')
      expect(events().map((e) => e.props.reason)).toEqual(['continue_failed'])
      const userItemId = agentJournalSubmissionKey(delivered[0].id)
      const current = store.getRecord(SESSION)!.lease.runtimeFence
      await journal.appendItem(
        { ...turn, recordId: 'turn-2' },
        { kind: 'turn', turnId: 'turn-2', state: 'running', userItemId },
        { fence: current, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await eventually(() => expect(events()).toHaveLength(2))
      // An extra sweep must not send a second continuation or move away from C.
      await tick()
      expect(delivered.map(({ account, model }) => ({ account, model }))).toEqual([
        { account: 'c', model: inherited ? undefined : MODEL }
      ])
      expect(h.vault().selectedAccountId).toBe('c')
      expectModelRecoveryTelemetry()
    } else {
      await tick()
      await tick()
      expect([selectedId(), vaultReads, delivered]).toEqual(['b', 0, []])
      expect(await h.tokenContents()).toBe(DESTINATION)
    }
    expect(h.settings().accountCooldowns?.antigravity).toEqual({
      'v1:m:a:a.gemini': cutReset,
      ...(scenario === 'fallback-to-c' && { [`v1:m:b:a.model.${MODEL}`]: NOW + 110 + DAY })
    })
    const accountB = h.vault().accounts.find((a) => a.id === 'b')
    expect([accountB?.credentials, accountB?.signedOutAt]).toEqual([DESTINATION, undefined])
  } finally {
    clock.mockRestore()
    await rig.dispose()
  }
}
