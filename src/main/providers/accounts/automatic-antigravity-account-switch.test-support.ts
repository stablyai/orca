import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { acpStructuredAgentDefinition } from '../../acp/session/acp-structured-agent-definitions'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { claudeAndCodexDeclared } from '../../native-chat/agent-session-wire/providers/testing/structured-agent-session-adapter-router.test-fixture'
import { switchTargetHold } from '../../runtime/agent-session/installation/switch-target-hold'
import { TerminalUsageLimit } from '../../runtime/terminal/recovery/terminal-usage-limit'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalAdapter
} from './automatic-switch-adapter'
import { onwardAdapterMethods } from './automatic-switch-onward'
import type * as telemetryClient from '../../telemetry/client'
import {
  createAgyHarness as createHarness,
  stopAgyHarnessRateLimits
} from './automatic-antigravity-account-switch.test-fixture'

const events = vi.hoisted((): { event: string; props: Record<string, unknown> }[] => [])
export const tracked = events
vi.mock('../../telemetry/client', async (orig) => ({
  ...(await orig<typeof telemetryClient>()),
  track: (event: string, props: Record<string, unknown>) => {
    events.push({ event, props })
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

export let root: string
export const createAgyHarness = (options?: Parameters<typeof createHarness>[1]) =>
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

export const AGY_MODEL = 'gemini-4-neon-high'

export async function startAgyChat(
  h: Awaited<ReturnType<typeof createAgyHarness>>,
  home: Awaited<ReturnType<typeof h.makeCut>>['home'],
  now: () => number,
  follow?: AutomaticSwitchAdapter['followHostMove']
) {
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
    followHostMove: follow,
    switch: (request) => h.switchRequest(request, now())
  }
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    reportsModel: AGY_MODEL,
    accountKey: () => selectedId() ?? '',
    acquiredAccountHome: () => home,
    now,
    attach: {
      agent: 'antigravity',
      provider: 'antigravity',
      accountHome: home,
      options: { model: AGY_MODEL },
      providerHandle: undefined
    },
    hostDeps: { agents, launchAccountHome: async () => home },
    wrapAdapter: (scripted) => ({
      ...scripted,
      acquire: async (input) => {
        const res = await scripted.acquire(input)
        const cursor = JSON.stringify({ v: 1, auth: 'agy-login', model: AGY_MODEL })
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
  return { rig, delivered }
}

export function agyTerminalSuspensionTrigger(
  terminal: AutomaticSwitchTerminalAdapter,
  now: number
): TerminalUsageLimit {
  const adapter: AutomaticSwitchAdapter = {
    provider: 'antigravity',
    label: 'Antigravity',
    after: () => 0,
    idle: () => true,
    stateKey: () => 'antigravity',
    switch: async () => undefined,
    terminal
  }
  return new TerminalUsageLimit({
    isSwitchingEnabled: () => false,
    adapters: () => new Map([['antigravity', adapter]]),
    paneMover: () => {
      throw new Error('unexpected paneMover')
    },
    hostLaunchHome: async () => null,
    readHookRow: () => null,
    phaseOf: () => 'done',
    readCooldowns: () => undefined,
    now: () => now
  })
}
