import {
  type ModelRefusalScenario,
  waitingScenarios,
  failReplacementModel,
  createAgyHarness,
  tracked,
  expectModelRecoveryTelemetry
} from './automatic-antigravity-account-switch.test-support'
import { expect, vi } from 'vitest'
import { appendRefusalTurn } from './automatic-antigravity-account-switch.test-fixture'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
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
export async function runModelRefusalFallback(scenario: ModelRefusalScenario, inherited = false) {
  let [now, vaultReads, prepareFired] = [NOW, 0, false]
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  const waiting = waitingScenarios.some((name) => name === scenario)
  const background = scenario === 'worker' || scenario === 'mail'
  const slow = scenario === 'slow-peer'
  const pause = Promise.withResolvers<void>()
  let seeded = scenario !== 'ten' && !slow
  const launched = new Map<string, string | undefined>()
  const refusedSessions = new Set<string>()
  let refusals = 0
  const cutReset =
    waiting ||
    scenario === 'twice' ||
    scenario === 'long-quota' ||
    scenario === 'again-c' ||
    scenario === 'budget'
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
    followHostMove: h.followHostMove,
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
          if (slow && input.sessionId !== SESSION) {
            await pause.promise
          }
          refusedSessions.add(input.sessionId)
          refusals++
          const mode = scenario === 'unconfirmed-refusal' ? 'timeout' : 'missing'
          await failReplacementModel(MODEL, mode, inherited)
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
      now += 10
      await appendRefusalTurn(rig, sessionId, NOW, cutReset, scenario === 'denied')
    }
    const ids = [SESSION]
    if (scenario === 'ten' || slow) {
      for (let i = 1; i < (slow ? 2 : 10); i++) {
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
    await appendLimit(SESSION)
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
    if (slow) {
      await eventually(() => expect(launched.get(ids[1])).toBe('c'))
      await tick(0)
      expect(selectedId()).toBe('c')
      await tick(10_000)
      expect(selectedId()).toBe('a')
      pause.resolve()
      await eventually(() => expect(refusals).toBe(2))
    }
    if (scenario !== 'unconfirmed-refusal') {
      await eventually(async () => {
        await tick(0)
        expect(selectedId()).toBe(waiting ? (scenario === 'b-first' ? 'b' : 'a') : 'c')
      })
    }
    if (scenario === 'ten' || slow) {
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
      expect(delivered.map((d) => d.account)).toEqual(Array(ids.length).fill('a'))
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
    const limitAgain = async (hours: number) => {
      const id = delivered.at(-1)!.id
      await rig.settleAccepted(id, id)
      await appendRefusalTurn(rig, SESSION, now, now + hours * HOUR, false, id)
      await tick()
      await tick()
    }
    if (
      scenario === 'denied' ||
      scenario === 'long-quota' ||
      scenario === 'again-c' ||
      scenario === 'budget'
    ) {
      await tick()
      if (scenario === 'denied') {
        await tick(16_000)
      }
      await eventually(() => expect(delivered.map((d) => d.account)).toEqual(['c']))

      if (scenario === 'long-quota') {
        await limitAgain(107)
        const state = await host.readUsageLimitContinue(SESSION)
        expect([selectedId(), state?.continueAt ?? state?.resetsAt]).toEqual(['a', cutReset])
        await tick(cutReset + 16_000 - now)
        await eventually(() => expect(delivered.map((d) => d.account)).toEqual(['c', 'a']))
        return
      }
      for (let n = 1; n <= 5; n++) {
        const hours = scenario === 'again-c' && n > 1 ? 5 : 1
        const due = now + hours * HOUR
        await limitAgain(hours)
        if (scenario === 'denied' && n === 1) {
          await tick(16_000)
          await eventually(() => expect(delivered.map((d) => d.account)).toEqual(['c', 'a']))
          continue
        }
        if (n > (scenario === 'denied' ? 2 : 1)) {
          expect((await journal.reads.usageLimitSweepCut())?.chain).toBe(n)
        }
        if (n === 5) {
          break
        }
        const state = await host.readUsageLimitContinue(SESSION)
        expect(state?.continueAt ?? state?.resetsAt).toBe(due)
        await tick(due - now - 1)
        expect(delivered).toHaveLength(n)
        await tick(16_001)
        await eventually(() => expect(delivered).toHaveLength(n + 1))
        if (scenario === 'again-c' && n === 3) {
          break
        }
      }
      if (scenario === 'budget') {
        host.usageLimitContinue.dispose()
        await rig.crashRestartHostFromDisk()
        listVisible = vi.spyOn(rig.store, 'listVisibleSessionIds')
      }
      await tick(NOW + 12 * HOUR - now)
      for (let pass = 0; pass < 5; pass++) {
        await tick(10_000)
      }
      await tick()
      expect(delivered).toHaveLength(scenario === 'again-c' ? 4 : 5)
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
      if (scenario === 'peer-move') {
        await tick(HOUR)
        await h.service.selectAccount('c')
        AGY_HOST_SELECTION.note(h.vault())
      }
      if (scenario === 'model-pick') {
        const option = { key: 'model', value: 'gemini-flash' }
        const envelope = {
          ...rig.envelope(option, 'agentSession.setOption', hostTestOperationId()),
          expectedRuntimeFence: store.getRecord(SESSION)!.lease.runtimeFence
        }
        expect(
          (await host.mutations.setOption(QUEUED_RIG_CALLER, { envelope, ...option })).ok
        ).toBe(true)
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
      for (
        let minute = scenario === 'peer-move' ? 61 : 1;
        minute < 120;
        minute += scenario === 'a-first' ? 1 : 30
      ) {
        await tick(NOW + minute * 60_000 - now)
      }
      expect([refusals, delivered.length]).toEqual([failed, 0])
      if (card) {
        expect(await rig.handoff(card)).toBeUndefined()
      }
      await tick(NOW + 2 * HOUR + 16_000 - now)
      await eventually(() => expect(delivered).toHaveLength(1))
      if (scenario === 'again-a') {
        const due = now + 3 * HOUR
        await limitAgain(3)
        expect((await host.readUsageLimitContinue(SESSION))?.resetsAt).toBe(due)
        await tick(due + 16_000 - now)
        await eventually(() => expect(delivered).toHaveLength(2))
        return
      }
      if (scenario === 'model-pick') {
        expect(delivered[0].model).toBe('gemini-flash')
      }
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
        { provider: 'legacy', agent: 'antigravity', sessionId: SESSION, recordId: 'turn-2' },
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
    pause.resolve()
    clock.mockRestore()
    await rig.dispose()
  }
}
