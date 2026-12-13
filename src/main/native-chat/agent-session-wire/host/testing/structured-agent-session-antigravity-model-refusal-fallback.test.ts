import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchSettings
} from '../../../../../shared/settings/host-owned-settings'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/antigravity-acp-launch-spec'
import { AGY_HOST_SELECTION } from '../../../../antigravity/agy-account-selection'
import { antigravityHostAccountHome } from '../../../../antigravity/antigravity-host-acp'
import { credential } from '../../../../antigravity/native-account-test-fixtures'
import { acpStructuredAgentDefinition } from '../../../../acp/session/acp-structured-agent-definitions'
import {
  DESTINATION,
  FOURTH,
  RESET,
  SOURCE,
  THIRD,
  createAgyHarness,
  storedAccount
} from '../../../../providers/accounts/automatic-antigravity-account-switch.test-fixture'
import { switchAntigravityAfterLimit } from '../../../../providers/accounts/automatic-antigravity-account-switch'
import { onwardAdapterMethods } from '../../../../providers/accounts/automatic-switch-onward'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../../providers/accounts/automatic-switch-adapter'
import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'
import { StructuredAgentRegistry } from '../../providers/structured-agent-registry'
import type { StructuredAgentSessionAdapter } from '../../providers/structured-agent-session-adapter'
import { AgentSessionStartFailure } from '../../startup/structured-agent-session-start-failure'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

vi.mock('../../../../antigravity/agy-login-change-watch', async (orig) => ({
  ...(await orig()),
  followAgyLoginChanges: () => ({ ready: Promise.resolve(), release: () => {} })
}))

let root = ''
let rig: QueuedMessageTestRig | undefined

beforeEach(async () => {
  vi.stubEnv('SSH_CONNECTION', '192.0.2.10 54000 192.0.2.20 22')
  root = await mkdtemp(join(tmpdir(), 'orca-agy-model-refusal-e2e-'))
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
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rig?.dispose()
  rig = undefined
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  await rm(root, { recursive: true, force: true })
})

async function setupAntigravityFallbackRig(options: {
  accounts: ReturnType<typeof storedAccount>[]
  refusingAccounts: ReadonlySet<string>
}) {
  let now = NOW + 1
  const harness = await createAgyHarness(root, {
    accounts: options.accounts,
    selectedAccountId: 'a',
    now: () => now
  })
  const syncSelection = () => {
    AGY_HOST_SELECTION.note(harness.vault())
  }
  syncSelection()

  const home = antigravityHostAccountHome(root)
  const model = 'claude-opus-5-5-high'
  const resumeCursor = JSON.stringify({ v: 1, auth: 'agy-login', model })

  const stateKey = (at: number) => {
    const activeCooldowns = Object.entries(harness.settings().accountCooldowns?.antigravity ?? {})
      .filter(([, until]) => Number.isFinite(until) && until > at)
      .map(([key]) => key)
      .sort()
      .join(',')
    return `${AGY_HOST_SELECTION.selectionRevision()}:${harness.vault().selectedAccountId}:${activeCooldowns}`
  }
  const launchAccountId = () => harness.vault().selectedAccountId ?? undefined
  const saveState = (patch: Partial<AutomaticAccountSwitchSettings>) => {
    Object.assign(harness.settings(), patch)
  }

  const adapter: AutomaticSwitchAdapter = {
    provider: 'antigravity',
    label: 'Antigravity',
    after: () => automaticAccountSwitchAfter(harness.settings(), 'antigravity'),
    idle: () => true,
    stateKey,
    ...onwardAdapterMethods('antigravity', () => harness.settings(), launchAccountId),
    switch: async (input) => {
      const outcome = await switchAntigravityAfterLimit(input, {
        runtime: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test runtime only reads getSettings.
          requireStore: () => ({ getSettings: () => harness.settings() }) as never,
          getUsageRateLimits: () => null,
          onAntigravityAccountSwitched: async () => {
            syncSelection()
            return {}
          }
        },
        settings: () => harness.settings(),
        saveState,
        flushState: async () => {},
        launchEnvironment: async () => ({ HOME: root }),
        now: () => now,
        service: harness.service
      })
      syncSelection()
      return outcome
    }
  }

  const openedOnAccounts: string[] = []
  let initialOpenDone = false
  let generationCount = 0
  const current = await createQueuedMessageTestRig({
    restartable: true,
    linksOnOpen: true,
    now: () => now,
    accountKey: () => harness.vault().selectedAccountId ?? 'a',
    launchAccountKey: () => harness.vault().selectedAccountId ?? 'a',
    attach: {
      provider: 'antigravity',
      agent: 'antigravity',
      accountHome: home,
      providerHandle: undefined
    },
    acquiredAccountHome: () => home,
    wrapAdapter: (scripted) => ({
      ...scripted,
      acquire: async (input) => {
        const acquired = await scripted.acquire(input)
        return { ...acquired, acquisitionGeneration: `generation-${++generationCount}` }
      },
      open: async (input) => {
        const selected = harness.vault().selectedAccountId ?? ''
        if (initialOpenDone) {
          openedOnAccounts.push(selected)
        }
        if (options.refusingAccounts.has(selected)) {
          throw new AgentSessionStartFailure(
            new Error(`antigravity could not use ${model}`),
            'never',
            agentSessionFailureFact('modelUnavailable', {
              detail: providerDiagnostic(model, 'log')
            })
          )
        }
        const opened = await scripted.open(input)
        const link = opened.link
        if (link?.handle.transport === 'acp') {
          return {
            ...opened,
            link: { ...link, handle: { ...link.handle, resumeCursor } }
          }
        }
        return opened
      }
    }),
    hostDeps: {
      agents: new StructuredAgentRegistry([
        {
          definition: acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC),
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test uses rig adapter, registry only provides definition.
          adapter: {
            compact: () => {
              throw new Error('unused')
            },
            copyConversation: () => {
              throw new Error('unused')
            }
          } as unknown as StructuredAgentSessionAdapter
        }
      ]),
      launchAccountHome: async () => home
    },
    usageLimitAutoContinue: {
      isAccountSwitchingEnabled: () => true,
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountWitness: () =>
        `${AGY_HOST_SELECTION.selectionRevision()}:${harness.vault().selectedAccountId}`,
      launchAccountId,
      automaticSwitchAdapters: new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
        ['antigravity', adapter]
      ])
    }
  })
  rig = current

  // Wait for account A's initial open and handle link (step 1), then seed its transcript file.
  await eventually(() => {
    const rec = current.store.getRecord(SESSION)
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    expect(rec?.providerHandleChain.length).toBeGreaterThan(0)
  })
  initialOpenDone = true
  await current.host.setSessionTabVisibility(SESSION, true)
  const rec = current.store.getRecord(SESSION)!
  const initialFence = rec.lease.runtimeFence
  const nativeId = rec.providerHandleChain.at(-1)!.handle.nativeId
  const transcriptDir = join(
    root,
    '.gemini',
    'antigravity-cli',
    'brain',
    nativeId,
    '.system_generated',
    'logs'
  )
  await mkdir(transcriptDir, { recursive: true })
  await writeFile(join(transcriptDir, 'transcript.jsonl'), '{}\n')
  await current.store.replaceSessionOptions({
    sessionId: SESSION,
    fence: initialFence,
    options: { model },
    now
  })

  // Step 2 hits a usage limit on account A.
  const { journal } = await current.host.conversation(SESSION)
  await appendUsageLimitedTurn(journal, { resetsAt: RESET, fence: initialFence })

  const readNotices = async () =>
    (await readTestJournalSnapshot(journal)).items
      .filter((item) => item.body.kind === 'status' && item.body.tone === 'notice')
      .map((item) => (item.body.kind === 'status' ? item.body.text : ''))

  return {
    rig: current,
    harness,
    openedOnAccounts,
    readNotices,
    advanceTo: (nextNow: number) => {
      now = nextNow
    }
  }
}

it('tries account C when fallback account B refuses the chat model and resumes step 2 with progress preserved', async () => {
  const env = await setupAntigravityFallbackRig({
    accounts: [
      storedAccount('a', SOURCE),
      storedAccount('b', DESTINATION),
      storedAccount('c', THIRD)
    ],
    refusingAccounts: new Set(['b'])
  })

  // Sweep 1 switches A -> B and triggers continuation on B, which fails with modelUnavailable.
  await env.rig.host.usageLimitContinue.tick()
  await eventually(() => expect(env.openedOnAccounts).toEqual(['b']))
  expect(env.harness.vault().selectedAccountId).toBe('b')

  // Wait for the start refusal to settle in the journal, then tick again: hops B -> C and dispatches step 2 on C.
  await eventually(async () => {
    const cut = await env.rig.host
      .collaboratorsForTests()
      .clientDelivery.readUsageLimitCut(SESSION, true)
    expect(cut?.modelUnavailable).toBeDefined()
  })

  env.advanceTo(NOW + 10_000)
  await env.rig.host.usageLimitContinue.tick()

  await eventually(() => expect(env.rig.dispatch).toHaveBeenCalledTimes(1))
  expect(env.harness.vault().selectedAccountId).toBe('c')
  expect(env.openedOnAccounts).toEqual(['b', 'c'])
  expect(env.harness.vault().accounts.find((a) => a.id === 'b')?.signedOutAt).toBeUndefined()
  expect(await env.readNotices()).toEqual([
    'Moved to b@example.invalid.',
    "b@example.invalid couldn't use this model. Switched to c@example.invalid."
  ])
})

it('waits for account A to reset when only fallback account B refuses the model, then switches back to A and resumes step 2', async () => {
  const env = await setupAntigravityFallbackRig({
    accounts: [storedAccount('a', SOURCE), storedAccount('b', DESTINATION)],
    refusingAccounts: new Set(['b'])
  })

  // Switch A -> B and attempt continuation on B, which refuses the model.
  await env.rig.host.usageLimitContinue.tick()
  await eventually(() => expect(env.openedOnAccounts).toEqual(['b']))
  await eventually(async () => {
    const cut = await env.rig.host
      .collaboratorsForTests()
      .clientDelivery.readUsageLimitCut(SESSION, true)
    expect(cut?.modelUnavailable).toBeDefined()
  })

  // Before A resets: stays on B, does not retry B, does not mark B signed out, and writes waiting notice.
  env.advanceTo(NOW + 10_000)
  await env.rig.host.usageLimitContinue.tick()
  expect(env.harness.vault().selectedAccountId).toBe('b')
  expect(env.openedOnAccounts).toEqual(['b'])
  expect(env.rig.dispatch).not.toHaveBeenCalled()
  expect(env.harness.vault().accounts.find((a) => a.id === 'b')?.signedOutAt).toBeUndefined()
  expect(await env.readNotices()).toEqual([
    'Moved to b@example.invalid.',
    "b@example.invalid couldn't use this model. Waiting for an eligible Antigravity account to reset."
  ])

  // Once A resets (+ grace): switches back B -> A, revises notice in place, and resumes step 2 on A.
  env.advanceTo(RESET + 20_000)
  await env.rig.host.usageLimitContinue.tick()

  await eventually(() => expect(env.rig.dispatch).toHaveBeenCalledTimes(1))
  expect(env.harness.vault().selectedAccountId).toBe('a')
  expect(env.openedOnAccounts).toEqual(['b', 'a'])
  expect(await env.readNotices()).toEqual([
    'Moved to b@example.invalid.',
    "b@example.invalid couldn't use this model. Switched to a@example.invalid."
  ])
})

it('skips already-refused account B when C also refuses, waits for A to reset, then resumes step 2 on A', async () => {
  const env = await setupAntigravityFallbackRig({
    accounts: [
      storedAccount('a', SOURCE),
      storedAccount('b', DESTINATION),
      storedAccount('c', THIRD)
    ],
    refusingAccounts: new Set(['b', 'c'])
  })

  // A -> B (B refuses model).
  await env.rig.host.usageLimitContinue.tick()
  await eventually(() => expect(env.openedOnAccounts).toEqual(['b']))
  await eventually(async () => {
    const cut = await env.rig.host
      .collaboratorsForTests()
      .clientDelivery.readUsageLimitCut(SESSION, true)
    expect(cut?.modelUnavailable?.hops).toBe(1)
  })

  // B -> C (C also refuses model).
  env.advanceTo(NOW + 10_000)
  await env.rig.host.usageLimitContinue.tick()
  await eventually(() => expect(env.openedOnAccounts).toEqual(['b', 'c']))
  await eventually(async () => {
    const cut = await env.rig.host
      .collaboratorsForTests()
      .clientDelivery.readUsageLimitCut(SESSION, true)
    expect(cut?.modelUnavailable?.hops).toBe(2)
  })

  // Before A resets: does NOT bounce back to B, stays on C, waits for A without writing :stop.
  env.advanceTo(NOW + 20_000)
  await env.rig.host.usageLimitContinue.tick()
  expect(env.harness.vault().selectedAccountId).toBe('c')
  expect(env.openedOnAccounts).toEqual(['b', 'c'])
  expect(env.rig.dispatch).not.toHaveBeenCalled()

  // Once A resets: switches C -> A and resumes step 2 on A.
  env.advanceTo(RESET + 20_000)
  await env.rig.host.usageLimitContinue.tick()
  await eventually(() => expect(env.rig.dispatch).toHaveBeenCalledTimes(1))
  expect(env.harness.vault().selectedAccountId).toBe('a')
  expect(env.openedOnAccounts).toEqual(['b', 'c', 'a'])
  expect(await env.readNotices()).toEqual([
    'Moved to b@example.invalid.',
    "b@example.invalid couldn't use this model. Switched to c@example.invalid.",
    "c@example.invalid couldn't use this model. Switched to a@example.invalid."
  ])
})

it('recovers back to A after cooldown in a 5-account pool when B, C, D, and E all refuse the model', async () => {
  const FIFTH = credential('e', 5)
  const env = await setupAntigravityFallbackRig({
    accounts: [
      storedAccount('a', SOURCE),
      storedAccount('b', DESTINATION),
      storedAccount('c', THIRD),
      storedAccount('d', FOURTH),
      storedAccount('e', FIFTH)
    ],
    refusingAccounts: new Set(['b', 'c', 'd', 'e'])
  })

  const waitHop = async (expectedAccounts: string[], expectedHops: number) => {
    await env.rig.host.usageLimitContinue.tick()
    await eventually(() => expect(env.openedOnAccounts).toEqual(expectedAccounts))
    await eventually(async () => {
      const cut = await env.rig.host
        .collaboratorsForTests()
        .clientDelivery.readUsageLimitCut(SESSION, true)
      expect(cut?.modelUnavailable?.hops).toBe(expectedHops)
    })
  }

  await waitHop(['b'], 1)
  env.advanceTo(NOW + 10_000)
  await waitHop(['b', 'c'], 2)
  env.advanceTo(NOW + 20_000)
  await waitHop(['b', 'c', 'd'], 3)
  env.advanceTo(NOW + 30_000)
  await waitHop(['b', 'c', 'd', 'e'], 4)

  // Before A resets: stays on E, waits for A without writing :stop.
  env.advanceTo(NOW + 40_000)
  await env.rig.host.usageLimitContinue.tick()
  expect(env.harness.vault().selectedAccountId).toBe('e')
  expect(env.openedOnAccounts).toEqual(['b', 'c', 'd', 'e'])
  expect(env.rig.dispatch).not.toHaveBeenCalled()

  // Once A resets: switches E -> A and resumes step 2 on A.
  env.advanceTo(RESET + 20_000)
  await env.rig.host.usageLimitContinue.tick()
  await eventually(() => expect(env.rig.dispatch).toHaveBeenCalledTimes(1))
  expect(env.harness.vault().selectedAccountId).toBe('a')
  expect(env.openedOnAccounts).toEqual(['b', 'c', 'd', 'e', 'a'])
})
