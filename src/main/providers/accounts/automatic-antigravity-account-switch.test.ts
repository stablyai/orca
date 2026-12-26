// @orca-isolated-worker -- Isolates fake app paths and AGY_HOST_SELECTION.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { runProcess } from '@orca/process-host'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { automaticAccountSwitchAfter } from '../../../shared/settings/host-owned-settings'
import { acpStructuredAgentDefinition } from '../../acp/session/acp-structured-agent-definitions'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { antigravityHostAccountHome } from '../../antigravity/acp/antigravity-host-acp'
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
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import type * as telemetryClient from '../../telemetry/client'
import { validate } from '../../telemetry/validator'
import type { AutomaticSwitchAdapter } from './automatic-switch-adapter'
import { onwardAdapterMethods } from './automatic-switch-onward'
import {
  DESTINATION,
  RESET,
  SOURCE,
  THIRD,
  createAgyHarness as createHarness,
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

const MODEL = 'gemini-4-neon-high'

async function runModelRefusalFallback(
  scenario: 'fallback-to-c' | 'unnamed-login' | 'switching-off'
) {
  let now = NOW
  const h = await createAgyHarness({
    now: () => now,
    onSwitched: () => AGY_HOST_SELECTION.note(h.vault())
  })
  AGY_HOST_SELECTION.note(h.vault())
  const home = antigravityHostAccountHome(root)
  const transcriptDir = join(
    root,
    '.gemini',
    'antigravity-cli',
    'brain',
    THREAD,
    '.system_generated',
    'logs'
  )
  await mkdir(transcriptDir, { recursive: true })
  await writeFile(join(transcriptDir, 'transcript.jsonl'), '{}\n')

  const baseAgents = claudeAndCodexDeclared()
  const agents = new StructuredAgentRegistry([
    ...baseAgents.registrations(),
    {
      definition: acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC),
      adapter: baseAgents.registration('codex')!.adapter
    }
  ])
  const selectedId = () => h.vault().selectedAccountId ?? undefined
  const launchKey = () => {
    const id = selectedId() ?? ''
    return scenario === 'unnamed-login' && id === 'b' ? 'boot:unnamed' : id
  }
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
    accountKey: launchKey,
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
        return {
          ...res,
          link: res.link
            ? {
                ...res.link,
                handle: {
                  ...res.link.handle,
                  resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: MODEL })
                }
              }
            : res.link
        }
      },
      open: async (input) => {
        if (selectedId() === 'b') {
          if (scenario === 'switching-off') {
            h.setAutomaticSwitching(false)
          }
          throw new AgentSessionStartFailure(
            new Error(`antigravity could not use ${MODEL}`),
            'never',
            agentSessionFailureFact('modelUnavailable', {
              detail: providerDiagnostic(MODEL, 'log'),
              modelConfirmedGone: true
            })
          )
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
          agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt: RESET } }),
          { surface: 'row' }
        )
      },
      { fence, turnScope: { kind: 'turn', turnItemId } }
    )

    // First sweep moves from limited account A to B.
    await host.usageLimitContinue.tick()
    expect(h.vault().selectedAccountId).toBe('b')

    // Second sweep sends the continuation on B, whose launch refuses the model and releases the lease.
    now += 100
    await host.usageLimitContinue.tick()

    if (scenario === 'fallback-to-c') {
      await eventually(async () => {
        if (h.vault().selectedAccountId !== 'c') {
          now += 100
          await host.usageLimitContinue.tick()
        }
        expect(h.vault().selectedAccountId).toBe('c')
      })
      now += 100
      await host.usageLimitContinue.tick()
      await eventually(() => expect(delivered).toHaveLength(1))
      await rig.settleAccepted(delivered[0].id, delivered[0].id)
      // An extra sweep must not send a second continuation or move away from C.
      now += 100
      await host.usageLimitContinue.tick()
      expect(delivered.map(({ account, model }) => ({ account, model }))).toEqual([
        { account: 'c', model: MODEL }
      ])
      expect(h.vault().selectedAccountId).toBe('c')
      const onwardAttempt = tracked.find(
        (e) =>
          e.event === 'automatic_account_switch_attempt' &&
          e.props.onward_cause === 'model-unavailable'
      )
      const onwardContinued = tracked.find(
        (e) =>
          e.event === 'automatic_account_switch_continued' &&
          e.props.onward_cause === 'model-unavailable'
      )
      expect(onwardAttempt?.props).toEqual({
        provider: 'antigravity',
        surface: 'chat',
        runtime: 'local',
        outcome: 'moved',
        onward: true,
        onward_cause: 'model-unavailable',
        hop: 2,
        previous: 'moved'
      })
      expect(onwardContinued?.props).toEqual({
        provider: 'antigravity',
        surface: 'chat',
        hop: 2,
        onward_cause: 'model-unavailable',
        result: 'turn_started',
        recover_ms_bucket: '<10s'
      })
      expect(validate('automatic_account_switch_attempt', onwardAttempt!.props).ok).toBe(true)
      expect(validate('automatic_account_switch_continued', onwardContinued!.props).ok).toBe(true)
    } else {
      await eventually(async () => {
        const rec = store.getRecord(SESSION)
        expect(rec?.lease.claimStatus).toBe('released')
        expect(rec?.launchedAccount?.accountId).toBe(launchKey())
        const snapshot = await readTestJournalSnapshot(journal)
        expect(
          snapshot.submissions.some((s) => s.origin === 'host' && s.dispatchState === 'rejected')
        ).toBe(true)
      })
      now += 100
      await host.usageLimitContinue.tick()
      now += 100
      await host.usageLimitContinue.tick()
      expect(h.vault().selectedAccountId).toBe('b')
      expect(delivered).toEqual([])
    }

    // Account B keeps its quota (no cooldown) and stays signed in in all scenarios.
    expect(h.settings().accountCooldowns?.antigravity).toEqual({ 'v1:m:a:a.gemini': RESET })
    const accountB = h.vault().accounts.find((a) => a.id === 'b')
    expect(accountB?.credentials).toBe(DESTINATION)
    expect(accountB?.signedOutAt).toBeUndefined()
  } finally {
    await rig.dispose()
  }
}

it('moves from B to C and continues once with the same model when B refuses the model, leaving B signed in without a cooldown', async () => {
  await runModelRefusalFallback('fallback-to-c')
})

it('does not switch past B when B launched under an unnamed Antigravity login', async () => {
  await runModelRefusalFallback('unnamed-login')
})

it('does not switch past B when automatic account switching is turned off', async () => {
  await runModelRefusalFallback('switching-off')
})
