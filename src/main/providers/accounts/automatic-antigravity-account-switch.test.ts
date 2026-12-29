// @orca-isolated-worker -- Isolates fake app paths and AGY_HOST_SELECTION.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { runProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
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
import { STALE_THRESHOLD_MS } from '../../rate-limits/service/service-types'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import type * as telemetryClient from '../../telemetry/client'
import { validate } from '../../telemetry/validator'
import { resolveAgySwitchCandidate } from './automatic-antigravity-quota-cuts'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import { onwardAdapterMethods } from './automatic-switch-onward'
import {
  DESTINATION,
  RESET,
  SOURCE,
  THIRD,
  createAgyHarness as createHarness,
  storedAccount,
  stopAgyHarnessRateLimits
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

const weekly = RESET + 48 * 3_600_000
const at = RESET + 12 * 60_000

const bucket = (id: string, usedPercent: number) => ({
  id,
  name: id,
  usedPercent,
  windowMinutes: 300,
  resetsAt: weekly,
  resetDescription: null
})
const usage = {
  provider: 'antigravity' as const,
  session: null,
  weekly: null,
  buckets: [bucket('gemini-5h', 0), bucket('gemini-weekly', 64)],
  updatedAt: at,
  error: null,
  status: 'ok' as const
}

it('returns to an account whose quota came back before its saved reset', async () => {
  const h = await createAgyHarness({
    accounts: [storedAccount('a', SOURCE, usage), storedAccount('b', DESTINATION)]
  })
  const first = await h.makeCut('chat-a', 'a', 'gemini-4-neon-high', weekly)
  expect(await h.runSwitch([first])).toMatchObject({ movedTo: 'b@example.invalid' })
  expect(h.settings().accountCooldownRefusedAt?.antigravity).toEqual({
    'v1:m:a:a.gemini': first.cut.turnEndedAt
  })
  const second = await h.makeCut('chat-b', 'b', 'gemini-4-neon-high', weekly)
  second.cut.turnEndedAt = at - 1
  expect(await h.runSwitch([second], at)).toMatchObject({ movedTo: 'a@example.invalid' })
  expect(h.vault().selectedAccountId).toBe('a')
  const hold = switchTargetHold('antigravity', h.settings, () => ({
    cachedAccountUsage: () => new Map(),
    cachedAntigravityAccounts: () => [
      { accountId: 'a', email: null, active: true, rateLimits: usage }
    ],
    cachedUsageRevision: () => 1
  }))
  expect(hold('a', 'gemini', at)).toBeUndefined()
})

it('keeps a recovered account blocked after it refuses the stop that moved to it', async () => {
  const b = storedAccount('b', DESTINATION, usage)
  const h = await createAgyHarness({ accounts: [storedAccount('a', SOURCE), b] })
  Object.assign(h.settings(), {
    accountCooldowns: { antigravity: { 'v1:m:b:a.gemini': weekly } },
    accountCooldownRefusedAt: { antigravity: { 'v1:m:b:a.gemini': RESET } }
  })
  const stop = await h.makeCut('chat-a', 'a', undefined, weekly)
  expect(await h.runSwitch([stop], at)).toMatchObject({ movedTo: 'b@example.invalid' })

  const refusedAt = at + 60_000
  const onward = {
    accountId: 'b',
    signedOutAt: refusedAt,
    cause: 'quota' as const,
    resetsAt: weekly
  }
  expect(await h.runSwitch([{ ...stop, launchedAccountId: 'b', onward }], refusedAt)).toMatchObject(
    { reasons: [{ reason: 'no-other-account' }] }
  )
  expect(
    resolveAgySwitchCandidate(
      [{ account: b }],
      h.settings(),
      'all',
      { runtime: 'host', wslDistro: null },
      refusedAt,
      STALE_THRESHOLD_MS
    )
  ).toEqual({ reason: 'all-cooling-down' })
})

const MODEL = 'gemini-4-neon-high'
type ReplacementInput = Parameters<typeof restoreReplacementModel>[0]

function failReplacementModelOnB(mode: 'missing' | 'timeout') {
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
      launch: { spec: ANTIGRAVITY_LAUNCH_SPEC } as unknown as ReplacementInput['launch'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restoreReplacementModel only reads exited and closed on connection.
      connection: connection as unknown as ReplacementInput['connection'],
      options,
      acquire: { options: { model: MODEL } },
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
  scenario: 'fallback-to-c' | 'unconfirmed-refusal' | 'reset-during-prepare'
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
      open: async (input) => {
        if (selectedId() === 'b') {
          await failReplacementModelOnB(scenario === 'unconfirmed-refusal' ? 'timeout' : 'missing')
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
    // First sweep moves from limited account A to B.
    await tick(0)
    expect(h.vault().selectedAccountId).toBe('b')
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
      // An extra sweep must not send a second continuation or move away from C.
      await tick()
      expect(delivered.map(({ account, model }) => ({ account, model }))).toEqual([
        { account: 'c', model: MODEL }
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

it('stays on B with zero vault inventories or sends when B fails an option write without confirming the model gone', async () => {
  await runModelRefusalFallback('unconfirmed-refusal')
})

it('writes no selection when the original reset is reached while preparing the move off B', async () => {
  await runModelRefusalFallback('reset-during-prepare')
})
