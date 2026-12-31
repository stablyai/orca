// @orca-isolated-worker -- Isolates fake app paths and AGY_HOST_SELECTION.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { runProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { restoreReplacementModel } from '../../acp/options/acp-new-session-model'
import { applyAcpSessionOption } from '../../acp/options/acp-session-option-write'
import { AcpStructuredOptions } from '../../acp/options/acp-structured-options'
import { acpStructuredAgentDefinition } from '../../acp/session/acp-structured-agent-definitions'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import { createAntigravityFileCredentialBackend } from '../../antigravity/credentials/native-file-credentials'
import { ANTIGRAVITY_CREDENTIAL_CONFLICT } from '../../antigravity/credentials/native-file-credential-stage'
import { readTestJournalSnapshot } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { claudeAndCodexDeclared } from '../../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import type * as telemetryClient from '../../telemetry/client'
import { validate } from '../../telemetry/validator'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import { onwardAdapterMethods } from './automatic-switch-onward'
import { recordAgySourceCooldowns } from './automatic-switch-source-recording'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import {
  DESTINATION,
  RESET,
  SOURCE,
  THIRD,
  createAgyHarness as createHarness,
  stopAgyHarnessRateLimits,
  storedAccount
} from './automatic-antigravity-account-switch.test-fixture'

const tracked = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
vi.mock('../../telemetry/client', async (orig) => ({
  ...(await orig<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => {
    tracked.push({ event, props })
    return true
  }
}))
vi.mock('../../antigravity/login/agy-login-change-watch', async (orig) => ({
  ...(await orig()),
  followAgyLoginChanges: () => ({ ready: Promise.resolve(), release: () => {} })
}))
vi.mock('../../rate-limits/providers/antigravity/antigravity-usage-host-program', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  prepareHostAntigravityRunner: vi.fn()
}))
vi.mock(
  '../../rate-limits/providers/antigravity/antigravity-inactive-account-usage',
  async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    fetchInactiveAntigravityAccountUsage: vi.fn()
  })
)

const exchangeSupported =
  process.platform === 'linux' &&
  (await runProcess({ program: '/usr/bin/mv', args: ['--help'], timeoutMs: 2_000 })
    .then(
      ({ code, stdout }) =>
        code === 0 && stdout.includes('--exchange') && stdout.includes('--no-copy')
    )
    .catch(() => false))

let root: string
const createAgyHarness = (options?: Parameters<typeof createHarness>[1]) =>
  createHarness(root, options)

beforeEach(async () => {
  // Match the fixture's file-backed login on hosts with a keyring.
  vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
  root = await mkdtemp(join(tmpdir(), 'orca-agy-automatic-'))
  setAppEnvironment({
    getPath: () => root,
    getAppPath: () => root,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

afterEach(async () => {
  tracked.length = 0
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  stopAgyHarnessRateLimits()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it.runIf(exchangeSupported)(
  'retains an external login published after the final compare and refuses another automatic write',
  async () => {
    const path = join(root, 'token')
    const foreign = join(root, 'external')
    const kept = join(`${path}.orca-swap`, 'token')
    const backend = createAntigravityFileCredentialBackend(path)
    await writeFile(path, SOURCE, { mode: 0o600 })
    await writeFile(foreign, THIRD, { mode: 0o600 })
    await expect(
      backend.write(DESTINATION, SOURCE, () => renameSync(foreign, path))
    ).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe(DESTINATION)
    expect(await readFile(kept, 'utf8')).toBe(THIRD)
    const publish = vi.fn()
    await expect(backend.write(SOURCE, DESTINATION, publish)).rejects.toThrow()
    expect(publish).not.toHaveBeenCalled()
    expect(await readFile(kept, 'utf8')).toBe(THIRD)
  }
)

it('rolls back pendingAutomaticSelection, cooldowns, and handled cuts on pre-publish conflict after beforeWrite without emitting switched', async () => {
  const onSwitched = vi.fn()
  const h = await createAgyHarness({ conflictAfterBeforeWrite: true, onSwitched })
  const cut = await h.makeCut('chat-conflict', 'a', 'gemini-4-neon-high')
  await expect(h.runSwitch([cut])).rejects.toThrow(ANTIGRAVITY_CREDENTIAL_CONFLICT)
  expect(onSwitched).not.toHaveBeenCalled()
  expect(h.vault().selectedAccountId).toBe('a')
  expect(h.vault().pendingAutomaticSelection).toBeUndefined()
  // Source-only cooldown evidence is preserved even when selection rolls back; handled cuts roll back.
  expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'v1:m:a:a.gemini': RESET })
  expect(h.settings().automaticAccountSwitchHandledCuts).toBeUndefined()
})

const MODEL = 'gemini-4-neon-high'
it('moves past a spent selection without charging it for the late chat', async () => {
  const h = await createAgyHarness({ selectedAccountId: 'b' })
  const cut = await h.makeCut(THREAD, 'a', MODEL)
  await h.runSwitch([{ ...cut, spentHost: () => true }])
  expect(h.vault().selectedAccountId).toBe('c')
  expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'v1:m:a:a.gemini': RESET })
})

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

async function runModelRefusalFallback(
  scenario: 'fallback-to-c' | 'unconfirmed-refusal' | 'reset-during-prepare',
  inherited = false
) {
  let [now, vaultReads, prepareFired] = [NOW, 0, false]
  const cutReset = scenario === 'reset-during-prepare' ? NOW + 5_000 : RESET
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
  const delivered: { id: string; account: string | undefined; model: string | undefined }[] = []
  const adapter: AutomaticSwitchAdapter = {
    provider: 'antigravity',
    label: 'Antigravity',
    after: () => automaticAccountSwitchAfter(h.settings(), 'antigravity'),
    idle: () => true,
    stateKey: () => selectedId() ?? '',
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
        const res = await scripted.acquire(input)
        const cursor = JSON.stringify({ v: 1, auth: 'agy-login', model: MODEL })
        return res.link
          ? { ...res, link: { ...res.link, handle: { ...res.link.handle, resumeCursor: cursor } } }
          : res
      },
      open: async (input) => {
        if (selectedId() === 'b') {
          const mode = scenario === 'unconfirmed-refusal' ? 'timeout' : 'missing'
          await failReplacementModelOnB(mode, inherited)
        }
        return scripted.open(input)
      },
      dispatch: async (input) => {
        delivered.push({
          id: input.clientMessageId,
          account: selectedId(),
          model: input.executionOptions?.model
        })
        return scripted.dispatch(input)
      }
    }),
    usageLimitAutoContinue: {
      accountWitness: () => selectedId() ?? '',
      launchAccountId: () => selectedId(),
      isAccountSwitchingEnabled: () => true,
      isEnabled: () => true,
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
    await host.tabs.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    const fence = store.getRecord(SESSION)!.lease.runtimeFence
    const turn = {
      provider: 'legacy' as const,
      agent: 'antigravity',
      sessionId: SESSION,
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

    // Wait for a full sweep rather than returning early while a background rerun is still running.
    const listVisible = vi.spyOn(store, 'listVisibleSessionIds')
    const tick = async (step = 100) => {
      now += step
      await eventually(async () => {
        const before = listVisible.mock.calls.length
        const pass = host.usageLimitContinue.tick()
        const started = listVisible.mock.calls.length > before
        await pass
        expect(started).toBe(true)
      })
    }
    // An interrupted manual pick left the login on A, so its limit still permits a switch.
    h.vault().pendingManualSelection = 'b'
    await tick(0)
    expect(h.vault().selectedAccountId).toBe('b')
    expect(h.vault().pendingManualSelection).toBeUndefined()
    vaultReads = 0
    // Second sweep sends the continuation on B, whose launch fails to select the model and releases the lease.
    await tick()

    if (scenario === 'fallback-to-c') {
      await eventually(async () => {
        if (h.vault().selectedAccountId !== 'c') {
          await tick(0)
        }
        expect(h.vault().selectedAccountId).toBe('c')
      })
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
      const findEvent = (event: string) =>
        tracked.find((e) => e.event === event && e.props.onward_cause === 'model-unavailable')
          ?.props
      const [onwardAttempt, onwardContinued] = [
        findEvent('automatic_account_switch_attempt'),
        findEvent('automatic_account_switch_continued')
      ]
      expect(onwardAttempt).toEqual({
        provider: 'antigravity',
        surface: 'chat',
        runtime: 'local',
        outcome: 'moved',
        onward: true,
        onward_cause: 'model-unavailable',
        hop: 2,
        previous: 'moved'
      })
      expect(onwardContinued).toEqual({
        commands_running: true,
        provider: 'antigravity',
        surface: 'chat',
        hop: 2,
        onward_cause: 'model-unavailable',
        result: 'turn_started',
        recover_ms_bucket: '<10s'
      })
      expect(validate('automatic_account_switch_attempt', onwardAttempt!).ok).toBe(true)
      expect(validate('automatic_account_switch_continued', onwardContinued!).ok).toBe(true)
    } else {
      await eventually(async () => {
        expect(store.getRecord(SESSION)?.lease.claimStatus).toBe('released')
        expect(
          (await readTestJournalSnapshot(journal)).submissions.some(
            (s) => s.origin === 'host' && s.dispatchState === 'rejected'
          )
        ).toBe(true)
      })
      if (scenario === 'reset-during-prepare') {
        // The refusal can be recorded after a sweep has already started.
        await eventually(async () => {
          if (!prepareFired) {
            await tick(0)
          }
          expect(prepareFired).toBe(true)
        })
      }
      await tick()
      await tick()
      expect(h.vault().selectedAccountId).toBe('b')
      expect(h.vault().pendingAutomaticSelection).toBeUndefined()
      expect(await h.tokenContents()).toBe(DESTINATION)
      expect(delivered).toEqual([])
      expect(scenario === 'unconfirmed-refusal' ? vaultReads : prepareFired).toBe(
        scenario === 'unconfirmed-refusal' ? 0 : true
      )
    }

    // Account B keeps its quota (no cooldown) and stays signed in in all scenarios.
    expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'v1:m:a:a.gemini': cutReset })
    const accountB = h.vault().accounts.find((a) => a.id === 'b')
    expect([accountB?.credentials, accountB?.signedOutAt]).toEqual([DESTINATION, undefined])
  } finally {
    await rig.dispose()
  }
}

it('moves from B to C and continues once with the same model when B refuses the model, leaving B signed in without a cooldown', async () => {
  await runModelRefusalFallback('fallback-to-c')
})

it('delivers one Continue on C when B lacks the last used model and no model was picked', async () => {
  await runModelRefusalFallback('fallback-to-c', true)
})

it('stays on B with zero vault inventories or sends when B fails an option write without confirming the model gone', async () => {
  await runModelRefusalFallback('unconfirmed-refusal')
})

it('writes no selection when the original reset is reached while preparing the move off B', async () => {
  await runModelRefusalFallback('reset-during-prepare')
})

const HOUR = 60 * 60_000
const DAY = 24 * HOUR

const agyReading = (
  updatedAt: number,
  h5: number,
  weekly: number,
  h5Reset: number,
  weeklyReset: number
) => {
  const b = (
    id: string,
    name: string,
    usedPercent: number,
    windowMinutes: number,
    resetsAt: number
  ) => ({
    id,
    name,
    group: 'Gemini',
    usedPercent,
    windowMinutes,
    resetsAt,
    resetDescription: null
  })
  const session = b('gemini-5h', 'Gemini · 5h', h5, 300, h5Reset)
  const wk = b('gemini-weekly', 'Gemini · Weekly', weekly, 10_080, weeklyReset)
  return {
    provider: 'antigravity' as const,
    session,
    weekly: wk,
    buckets: [session, wk],
    updatedAt,
    error: null,
    status: 'ok' as const
  }
}

async function saveAgyReading(
  h: Awaited<ReturnType<typeof createAgyHarness>>,
  accountId: string,
  rateLimits: ReturnType<typeof agyReading>
) {
  await h.service.runPromptFreeUsageOp(async ({ store }) => {
    const vault = await store.read()
    const acc = vault.accounts.find((a) => a.id === accountId)
    if (acc) {
      acc.usage = [{ target: { runtime: 'host', wslDistro: null }, rateLimits, source: 'active' }]
      await store.write(vault)
    }
  })
  await h.rateLimits?.syncAntigravityAccountsSnapshot()
}

it('continues once on A when a day-old reading after A refusal shows 0/64 with the same end', () =>
  continueOnA())

it.each([400, 10 * HOUR])(
  'continues once on A after a hand pick and a reset %i ms earlier',
  (gap) => continueOnA(gap)
)
it.each(['room', 'full', 'before'] as const)(
  'checks A after a hand pick without a second refusal (%s)',
  (state) => continueOnA(state)
)

async function continueOnA(pick?: number | 'room' | 'full' | 'before') {
  let now = NOW
  const end = NOW + 4 * DAY
  const h = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
    selectedAccountId: 'a',
    now: () => now,
    withRateLimits: true,
    onSwitched: () => AGY_HOST_SELECTION.note(h.vault())
  })
  AGY_HOST_SELECTION.note(h.vault())
  const { home } = await h.makeCut(THREAD, 'a', MODEL, end)
  const baseAgents = claudeAndCodexDeclared()
  const agents = new StructuredAgentRegistry([
    ...baseAgents.registrations(),
    {
      definition: acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC),
      adapter: baseAgents.registration('codex')!.adapter
    }
  ])
  const selectedId = () => h.vault().selectedAccountId ?? undefined
  const delivered: { id: string; account: string | undefined }[] = []
  const adapter: AutomaticSwitchAdapter = {
    provider: 'antigravity',
    label: 'Antigravity',
    after: () => automaticAccountSwitchAfter(h.settings(), 'antigravity'),
    idle: () => true,
    stateKey: () => selectedId() ?? '',
    targetHold: switchTargetHold('antigravity', h.settings, () => h.rateLimits),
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
      options: { model: MODEL },
      providerHandle: undefined
    },
    hostDeps: { agents, launchAccountHome: async () => home },
    wrapAdapter: (scripted) => ({
      ...scripted,
      acquire: async (input) => {
        const res = await scripted.acquire(input)
        const cursor = JSON.stringify({ v: 1, auth: 'agy-login', model: MODEL })
        return res.link
          ? { ...res, link: { ...res.link, handle: { ...res.link.handle, resumeCursor: cursor } } }
          : res
      },
      dispatch: async (input) => {
        delivered.push({ id: input.clientMessageId, account: selectedId() })
        return scripted.dispatch(input)
      }
    }),
    usageLimitAutoContinue: {
      accountWitness: () => selectedId() ?? '',
      launchAccountId: () => selectedId(),
      isAccountSwitchingEnabled: () => true,
      isEnabled: () => true,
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
    await host.tabs.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    const refuse = async (turnId: string, resetsAt: number, target: string, wait = false) => {
      const fence = store.getRecord(SESSION)!.lease.runtimeFence
      const turn = {
        provider: 'legacy' as const,
        agent: 'antigravity',
        sessionId: SESSION,
        recordId: turnId
      }
      const turnItemId = agentJournalItemKey(turn)
      now += 10
      await journal.appendItem(
        turn,
        {
          kind: 'turn',
          turnId,
          providerTurnId: turnId,
          state: 'completed',
          outcome: 'failure',
          startedAt: now - 10,
          completedAt: now - 5
        },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await journal.appendItem(
        { provider: 'orca', clientMessageId: `${turnId}-limit` },
        {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } }),
            { surface: 'row' }
          )
        },
        { fence, turnScope: { kind: 'turn', turnItemId } }
      )
      if (wait) {
        await h.service.selectAccount('a')
        AGY_HOST_SELECTION.note(h.vault())
      }
      await host.usageLimitContinue.tick()
      expect(h.vault().selectedAccountId).toBe(target)
      now += 100
      await host.usageLimitContinue.tick()
      if (wait) {
        const state = await host.readUsageLimitContinue(SESSION)
        expect(state?.continueAt ?? state?.resetsAt).toBe(end)
        return
      }
      await eventually(() => expect(delivered.at(-1)?.account).toBe(target))
      const { id } = delivered.at(-1)!
      await rig.settleAccepted(id, id)
      now += 100
      await host.usageLimitContinue.tick()
    }
    await refuse('turn-a', end, 'b')
    await h.settleRateLimits()
    if (pick !== undefined) {
      now += HOUR
      await h.service.selectAccount('a')
      AGY_HOST_SELECTION.note(h.vault())
      h.settings().accountCooldowns = {}
      h.settings().accountFallbackCooldowns = {}
      if (typeof pick === 'number') {
        const again = await h.makeCut('other-chat', 'a', MODEL, end - pick)
        again.cut.turnEndedAt = now - 1
        expect(await h.runSwitch([again], now)).toMatchObject({ movedTo: 'b@example.invalid' })
      } else {
        await h.service.selectAccount('b')
        AGY_HOST_SELECTION.note(h.vault())
      }
      await h.settleRateLimits()
    }
    const at = pick === 'before' ? NOW - 1 : NOW + 12 * HOUR
    const reset = NOW + (pick === undefined ? 17 : 40) * HOUR
    await saveAgyReading(h, 'a', agyReading(at, pick === 'full' ? 100 : 0, 64, reset, end))
    now = NOW + 36 * HOUR
    const wait = pick === 'full' || pick === 'before'
    if (wait) {
      h.setAutomaticSwitching(false)
    }
    await refuse('turn-b', pick === undefined ? end + DAY : now + 3 * HOUR, 'a', wait)
    expect(delivered.map((d) => d.account)).toEqual(wait ? ['b'] : ['b', 'a'])
  } finally {
    await rig.dispose()
  }
}

it.each(['direct', 'after-switch'] as const)(
  'skips A on the next message after A refuses again with the same end (%s)',
  async (mode) => {
    let now = NOW
    const end = NOW + 4 * DAY
    const h = await createAgyHarness({ now: () => now })
    const cutA = await h.makeCut('chat-a', 'a', MODEL, end)
    expect(await h.runSwitch([cutA], now)).toMatchObject({ movedTo: 'b@example.invalid' })

    now = NOW + 1_000
    const cutB = await h.makeCut('chat-b', 'b', MODEL, NOW + 2 * HOUR)
    cutB.cut.turnEndedAt = now - 1
    expect(await h.runSwitch([cutB], now)).toMatchObject({ movedTo: 'c@example.invalid' })

    await saveAgyReading(h, 'a', agyReading(NOW + 12 * HOUR, 0, 64, NOW + 17 * HOUR, end))

    now = NOW + 36 * HOUR
    const cutC = await h.makeCut('chat-c', 'c', MODEL, NOW + 5 * DAY)
    cutC.cut.turnEndedAt = now - 1
    expect(await h.runSwitch([cutC], now)).toMatchObject({ movedTo: 'a@example.invalid' })
    expect(h.vault().selectedAccountId).toBe('a')

    now += 2_000
    const repeatCut =
      mode === 'direct'
        ? {
            ...(await h.makeCut('chat-a2', 'a', MODEL, end)),
            cut: {
              ...(await h.makeCut('chat-a2', 'a', MODEL, end)).cut,
              turnEndedAt: now - 1
            }
          }
        : {
            ...cutC,
            onward: {
              accountId: 'a',
              signedOutAt: now - 1,
              cause: 'quota' as const,
              resetsAt: end
            }
          }
    expect(await h.runSwitch([repeatCut], now)).toMatchObject({ movedTo: 'b@example.invalid' })

    now += 2_000
    const nextB = await h.makeCut('chat-b2', 'b', MODEL, NOW + 5 * DAY)
    nextB.cut.turnEndedAt = now - 1
    expect(await h.runSwitch([nextB], now)).toMatchObject({
      reasons: [expect.objectContaining({ reason: 'all-cooling-down' })]
    })
    expect(h.vault().selectedAccountId).toBe('b')
  }
)

it('keeps A blocked when 5h is full, reading predates refusal, or the same message already left A', async () => {
  const end = NOW + 4 * DAY
  for (const kind of ['5h-full', 'before-refusal', 'same-message'] as const) {
    let now = NOW
    const h = await createAgyHarness({
      accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
      selectedAccountId: 'a',
      now: () => now
    })
    const cutA = await h.makeCut(`chat-${kind}`, 'a', MODEL, end)
    expect(await h.runSwitch([cutA], now)).toMatchObject({ movedTo: 'b@example.invalid' })
    const reading =
      kind === '5h-full'
        ? agyReading(NOW + 12 * HOUR, 100, 64, NOW + 40 * HOUR, end)
        : kind === 'before-refusal'
          ? agyReading(NOW - 10_000, 0, 64, NOW + 40 * HOUR, end)
          : agyReading(NOW + 12 * HOUR, 0, 64, NOW + 17 * HOUR, end)
    await saveAgyReading(h, 'a', reading)

    now = NOW + 36 * HOUR
    const cutB =
      kind === 'same-message'
        ? {
            ...cutA,
            onward: {
              accountId: 'b',
              signedOutAt: now - 1,
              cause: 'quota' as const,
              resetsAt: end + DAY
            }
          }
        : {
            ...(await h.makeCut(`chat-b-${kind}`, 'b', MODEL, end + DAY)),
            cut: {
              ...(await h.makeCut(`chat-b-${kind}`, 'b', MODEL, end + DAY)).cut,
              turnEndedAt: now - 1
            }
          }
    expect(await h.runSwitch([cutB], now)).toMatchObject({
      reasons: [
        expect.objectContaining({
          reason: kind === 'same-message' ? 'no-other-account' : 'all-cooling-down'
        })
      ]
    })
    expect(h.vault().selectedAccountId).toBe('b')
  }
})

it('keeps burst Antigravity refusals under 60 s blocked through the recorder until a reading after 61 s, then re-blocks at 70 s', async () => {
  let [now, saves] = [NOW, 0]
  const end = NOW + 4 * DAY
  const h = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
    selectedAccountId: 'a',
    now: () => now,
    onSaveState: () => void (saves += 1)
  })
  const cutAt = async (id: string, accountId: string, at: number, resetsAt: number) => {
    const entry = await h.makeCut(id, accountId, MODEL, resetsAt)
    entry.cut.turnEndedAt = at
    return entry
  }
  const recordA = async (id: string, at: number) => {
    const trigger = await cutAt(id, 'a', at, end)
    const before = saves
    recordAgySourceCooldowns(
      [{ trigger, source: 'a', group: 'gemini' }],
      automaticAccountSwitchAfter(h.settings(), 'antigravity'),
      at,
      new Set(['a', 'b']),
      trigger.home,
      () => true,
      {
        settings: h.settings,
        saveState: (patch) => {
          saves += 1
          Object.assign(h.settings(), patch)
        }
      }
    )
    return saves - before
  }

  expect(await h.runSwitch([await cutAt('chat-burst-a0', 'a', NOW, end)], now)).toMatchObject({
    movedTo: 'b@example.invalid'
  })
  const initialFb = h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']
  expect(initialFb).toBeDefined()

  await saveAgyReading(h, 'a', agyReading(NOW + 1, 0, 64, NOW + 5 * HOUR, end))
  now = NOW + 2_000
  expect(await recordA('chat-burst-a2', now)).toBe(0)
  expect(h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']).toBe(initialFb)
  expect(
    await h.runSwitch([await cutAt('chat-burst-b2', 'b', now, NOW + 10_000)], now)
  ).toMatchObject({ reasons: [expect.objectContaining({ reason: 'all-cooling-down' })] })
  expect(h.vault().selectedAccountId).toBe('b')

  await saveAgyReading(h, 'a', agyReading(NOW + 30_000, 0, 64, NOW + 5 * HOUR, end))
  now = NOW + 59_000
  expect(await recordA('chat-burst-a59', now)).toBe(0)
  expect(h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']).toBe(initialFb)
  expect(
    await h.runSwitch([await cutAt('chat-burst-b59', 'b', now, NOW + 61_000)], now)
  ).toMatchObject({ reasons: [expect.objectContaining({ reason: 'all-cooling-down' })] })
  expect(h.vault().selectedAccountId).toBe('b')

  await saveAgyReading(h, 'a', agyReading(NOW + 61_001, 0, 64, NOW + 5 * HOUR, end))
  now = NOW + 62_000
  expect(
    await h.runSwitch([await cutAt('chat-burst-b62', 'b', now, NOW + 68_000)], now)
  ).toMatchObject({ movedTo: 'a@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('a')

  now = NOW + 70_000
  expect(await h.runSwitch([await cutAt('chat-burst-a70', 'a', now, end)], now)).toMatchObject({
    movedTo: 'b@example.invalid'
  })
  expect(h.settings().accountFallbackCooldowns?.antigravity?.['v1:m:a:a.gemini']).toBeGreaterThan(
    initialFb!
  )
  now = NOW + 71_000
  expect(await h.runSwitch([await cutAt('chat-burst-b71', 'b', now, end)], now)).toMatchObject({
    reasons: [expect.objectContaining({ reason: 'all-cooling-down' })]
  })
  expect(h.vault().selectedAccountId).toBe('b')
})
