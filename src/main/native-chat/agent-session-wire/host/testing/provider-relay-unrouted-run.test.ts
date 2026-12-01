import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import {
  installProviderRelayRoute,
  installProviderRelayRunGate,
  launchRelayedProviderProcess,
  providerRelayRunUnknown,
  setProviderRelayRunPlacement,
  takeProviderRelayHandedBack,
  takeProviderRelayRunPlacement,
  KeptProviderRelayUnreachableError
} from '../../../../provider-relay/app-provider-relays'
import { handedBack } from '../../../../provider-relay/provider-relay-attached-agents'
import {
  pinProviderRelayFront,
  providerRelayFrontPinned,
  takeProviderRelayFrontPin,
  takeProviderRelayFrontRefused
} from '../../../../provider-relay/provider-relay-front-pins'
import { installProviderRelayRecords } from '../../../../provider-relay/provider-relay-placed-records'
import { providerRelayRunGate } from '../../../../provider-relay/provider-relay-run-liveness'
import {
  agentProvenGone,
  cancelProviderRelayExitProbes
} from '../../../../provider-relay/provider-relay-exit-probes'
import { noteKeptProviderRelayUnderNewerOrca } from '../../../../provider-relay/provider-relay-kept-rebind'
import { probeAgentSessionProcessIdentity } from '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import type * as IdentityProbe from '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { providerDiagnosticOf } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { StructuredAgentSessionKeptOpens } from '../../delivery/structured-agent-session-kept-open-reconciler'
import { failedAcquisitionSettlement } from '../../acquisition/structured-agent-session-failed-create-refusal'
import { AgentSessionAcquisitionExitProvenError } from '../../acquisition/structured-agent-session-acquisition-errors'
import { AgentSessionPreSpawnError } from '../../providers/structured-agent-session-adapter-errors'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import {
  INSTANCE,
  SESSION,
  chat,
  exitedPid,
  identity,
  liveAgent,
  relayed
} from './provider-relay-kept-run.test-fixture'

vi.mock(
  '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe',
  async (importOriginal) => {
    const actual = await importOriginal<typeof IdentityProbe>()
    return {
      ...actual,
      probeAgentSessionProcessIdentity: vi.fn(actual.probeAgentSessionProcessIdentity)
    }
  }
)

// With no route to any daemon, a chat whose last run was relayed starts nothing until that run's
// agent is proven gone; a refusal changes nothing a later start relies on.

const UNROUTED_DETAIL =
  "This chat's agent may still be running from an earlier session. Send again once it stops."
const records = (record: unknown) => ({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay reads only a record's placement fields
  get: () => record as never,
  list: () => []
})
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused or unrouted launch reads no launch field
const NO_LAUNCH = {} as never
const launch = (only?: 'reattach') =>
  launchRelayedProviderProcess(
    NO_LAUNCH,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unrouted launch reads only chatKey and only
    { chatKey: SESSION, ...(only ? { only } : {}) } as never
  )

afterEach(() => {
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  handedBack.delete(SESSION)
  takeProviderRelayFrontPin(SESSION)
  takeProviderRelayFrontRefused(SESSION)
  takeProviderRelayRunPlacement(SESSION)
  noteKeptProviderRelayUnderNewerOrca(SESSION, false)
})

function keptOpens(record: unknown) {
  const settle = vi.fn(async () => {})
  const opens = new StructuredAgentSessionKeptOpens({
    sessions: new Map(),
    serialize: (_id, task) => task(),
    trackStart: (start) => start,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only the record's run fields
    record: () => record as never,
    fence: () => 4,
    settle,
    logger: { warn: () => {} }
  })
  return { opens, settle }
}

it.skipIf(process.platform === 'win32')(
  "with no route, the host gate holds a relayed run until its agent's exit is proven",
  async () => {
    const { pid, agent } = liveAgent()
    const { opens, settle } = keptOpens(chat(relayed(exitedPid(), pid)))
    expect(await providerRelayRunGate(SESSION, 'unknown')).toBe('unknown')
    const exited = once(agent, 'exit')
    agent.kill('SIGKILL')
    await exited
    expect(await providerRelayRunGate(SESSION, 'unknown')).toBe('gone')
    // Nothing was opened as kept, so nothing is settled and no retry is armed.
    expect(settle).not.toHaveBeenCalled()
    expect(providerRelayRunUnknown(SESSION)).toBe(false)
    opens.dispose()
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
    expect(await providerRelayRunGate(SESSION, 'unknown')).toBe('unknown')
    opens.dispose()
  }
)

it('a closed chat stops waiting on its probe', async () => {
  const probe =
    Promise.withResolvers<Awaited<ReturnType<typeof probeAgentSessionProcessIdentity>>>()
  vi.mocked(probeAgentSessionProcessIdentity).mockReturnValueOnce(probe.promise)
  const waiting = agentProvenGone({ chatKey: SESSION, current: () => true }, identity(1), 60_000)
  cancelProviderRelayExitProbes(SESSION)
  expect(await waiting).toBe(false)
  probe.resolve({ outcome: 'pid-absent' })
})

it('a refused start changes nothing; an allowed one changes exactly what it did before', async () => {
  installProviderRelayRecords(records(null))
  let verdict: 'unknown' | 'gone' = 'unknown'
  installProviderRelayRunGate(async () => verdict)
  const seed = () => {
    handedBack.add(SESSION)
    pinProviderRelayFront(SESSION, 'start-a')
    setProviderRelayRunPlacement(SESSION, {
      kind: 'relayed',
      relayId: 'r-1',
      daemon: { instance: INSTANCE, pid: 7, startedAtMs: 1 }
    })
  }
  for (const only of ['reattach', undefined] as const) {
    seed()
    await expect(launch(only)).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(handedBack.has(SESSION)).toBe(true)
    expect(providerRelayFrontPinned(SESSION)).toBe(true)
    expect(takeProviderRelayFrontRefused(SESSION)).toBe(false)
    expect(takeProviderRelayRunPlacement(SESSION).kind).toBe('relayed')
  }
  verdict = 'gone'
  seed()
  await expect(launch('reattach')).resolves.toBeNull()
  expect(takeProviderRelayHandedBack(SESSION)).toBe(false)
  // A reattach-only probe reads the pin and leaves it for the spawn.
  expect(providerRelayFrontPinned(SESSION)).toBe(true)
  expect(takeProviderRelayRunPlacement(SESSION).kind).toBe('direct')
  seed()
  await expect(launch()).rejects.toThrow('agent_tool_front_moved')
  expect(providerRelayFrontPinned(SESSION)).toBe(false)
  expect(takeProviderRelayFrontRefused(SESSION)).toBe(true)
})

it('the refusal names an earlier session, however it is wrapped, and proves no exit', () => {
  noteKeptProviderRelayUnderNewerOrca(SESSION, true)
  const refused = new KeptProviderRelayUnreachableError(SESSION, 'unrouted')
  const wording = { record: null, newSession: false }
  for (const error of [
    refused,
    new AgentSessionPreSpawnError(refused),
    new AgentSessionAcquisitionExitProvenError(refused)
  ]) {
    expect(providerDiagnosticOf(error)?.text).toBe(UNROUTED_DETAIL)
    expect(failedAcquisitionSettlement(error, wording).exitProof).toBe('unproven')
  }
  noteKeptProviderRelayUnderNewerOrca(SESSION, false)
  expect(providerDiagnosticOf(new KeptProviderRelayUnreachableError(SESSION))?.text).toContain(
    'Send again once Orca reconnects to it.'
  )
})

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
  installProviderRelayRecords(records(null))
  await expect(launch('reattach')).rejects.toThrow('agent_kept_running_unreachable')
  installProviderRelayRunGate(async () => 'gone')
  await expect(launch('reattach')).resolves.toBeNull()
})

it('a real host answers for its own chats, and once its delivery stops a start fails closed', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    installProviderRelayRecords(records(null))
    // The host's gate reads its own store, where this chat's last run was never relayed.
    await expect(launch('reattach')).resolves.toBeNull()
    rig.host.stopDelivery()
    await expect(launch('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
  } finally {
    await rig.dispose()
  }
})
