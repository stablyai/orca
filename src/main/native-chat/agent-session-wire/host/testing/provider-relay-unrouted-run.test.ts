import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import {
  installProviderRelayRoute,
  installProviderRelayRunGate,
  launchRelayedProviderProcess,
  providerRelayRunUnknown,
  takeProviderRelayRunPlacement,
  KeptProviderRelayUnreachableError
} from '../../../../provider-relay/app-provider-relays'
import { handedBack } from '../../../../provider-relay/provider-relay-attached-agents'
import {
  takeProviderRelayFrontPin,
  takeProviderRelayFrontRefused
} from '../../../../provider-relay/provider-relay-front-pins'
import { installProviderRelayRecords } from '../../../../provider-relay/provider-relay-placed-records'
import { providerRelayRunGate } from '../../../../provider-relay/provider-relay-run-liveness'
import type { ProviderRelayRunRecord } from '../../../../provider-relay/provider-relay-run-liveness'
import type { ProviderProcessLaunch } from '../../../../provider-process/provider-process-launch'
import { CODEX_RELAY_WORK_MARKERS } from '../../../../codex/app-server/codex-app-server-relay'
import { probeAgentSessionProcessIdentity } from '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import type * as IdentityProbe from '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { StructuredAgentSessionKeptOpens } from '../../delivery/structured-agent-session-kept-open-reconciler'
import {
  SESSION,
  chat,
  exitedPid,
  liveAgent,
  relayed
} from './provider-relay-kept-run.test-fixture'

/** The real probe, kept so each test starts on it again. */
const real = vi.hoisted(
  (): { probe: typeof IdentityProbe.probeAgentSessionProcessIdentity | null } => ({ probe: null })
)

vi.mock(
  '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe',
  async (importOriginal) => {
    const actual = await importOriginal<typeof IdentityProbe>()
    real.probe = actual.probeAgentSessionProcessIdentity
    return {
      ...actual,
      probeAgentSessionProcessIdentity: vi.fn(actual.probeAgentSessionProcessIdentity)
    }
  }
)

// With no route to any daemon, a chat whose last run was relayed starts nothing until that run's
// agent is proven gone; a refusal changes nothing a later start relies on.

/** This process records runs, none of them relayed. */
const NO_RELAYED_RUNS = { get: () => null, list: () => [] }
const AGENT: ProviderProcessLaunch = { command: 'agent', args: [], cwd: '/' }
const launch = (only?: 'reattach') =>
  launchRelayedProviderProcess(AGENT, {
    chatKey: SESSION,
    markers: CODEX_RELAY_WORK_MARKERS,
    ...(only ? { only } : {})
  })

afterEach(() => {
  // Queued answers go, and every test starts on the real probe again.
  const probe = vi.mocked(probeAgentSessionProcessIdentity).mockReset()
  if (real.probe) {
    probe.mockImplementation(real.probe)
  }
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  handedBack.delete(SESSION)
  takeProviderRelayFrontPin(SESSION)
  takeProviderRelayFrontRefused(SESSION)
  takeProviderRelayRunPlacement(SESSION)
})

function keptOpens(record: ProviderRelayRunRecord) {
  const settle = vi.fn(async () => {})
  const opens = new StructuredAgentSessionKeptOpens({
    sessions: new Map(),
    serialize: (_id, task) => task(),
    trackStart: (start) => start,
    record: () => record,
    fence: () => 4,
    settle,
    reattachKept: async () => 'attached',
    logger: { warn: () => {} }
  })
  return { opens, settle }
}

it.skipIf(process.platform === 'win32')(
  "with no route, the host gate holds a relayed run until its agent's exit is proven",
  async () => {
    const { pid, agent } = liveAgent()
    const { opens, settle } = keptOpens(chat(relayed(exitedPid(), pid)))
    try {
      expect(await providerRelayRunGate(SESSION, 'unknown')).toBe('unknown')
      const exited = once(agent, 'exit')
      agent.kill('SIGKILL')
      await exited
      expect(await providerRelayRunGate(SESSION, 'unknown')).toBe('gone')
      // Nothing was opened as kept, so nothing is settled and no retry is armed.
      expect(settle).not.toHaveBeenCalled()
      expect(providerRelayRunUnknown(SESSION)).toBe(false)
    } finally {
      agent.kill('SIGKILL')
      opens.dispose()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'a present pid that proves neither its token nor its start time keeps the run held',
  async () => {
    vi.mocked(probeAgentSessionProcessIdentity).mockResolvedValueOnce({
      outcome: 'indeterminate',
      reason: 'pid present but neither spawn token nor start time could be verified'
    })
    const { opens } = keptOpens(chat(relayed(exitedPid(), exitedPid())))
    try {
      expect(await providerRelayRunGate(SESSION, 'unknown')).toBe('unknown')
    } finally {
      opens.dispose()
    }
  }
)

it('with no route, a start consults the gate whenever one exists and fails closed without it', async () => {
  // No host at all: nothing records a run here, so nothing is held.
  await expect(launch('reattach')).resolves.toBeNull()
  // A gate without records (a host's own store) is asked, never bypassed.
  installProviderRelayRunGate(async () => 'unknown')
  await expect(launch('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  installProviderRelayRunGate(async () => 'gone')
  await expect(launch('reattach')).resolves.toBeNull()
  // Records with the gate gone (a host stopping its delivery): fail closed.
  installProviderRelayRunGate(null)
  installProviderRelayRecords(NO_RELAYED_RUNS)
  await expect(launch('reattach')).rejects.toThrow('agent_kept_running_unreachable')
  installProviderRelayRunGate(async () => 'gone')
  await expect(launch('reattach')).resolves.toBeNull()
})
