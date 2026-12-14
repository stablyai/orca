import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  installProviderRelayRunGate,
  KeptProviderRelayUnreachableError,
  providerRelayRunUnknown,
  setProviderRelayRunPlacement
} from '../../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../../provider-relay/provider-relay-placed-records'
import { probeAgentSessionProcessIdentity } from '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import type * as IdentityProbe from '../../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import type { ClaudeStreamJsonLaunch } from '../../../../claude/claude-stream-json-connection'
import { claudeChatConnectionOpener } from '../../../../claude/relay/claude-kept-agent-connection'
import { resolveClaudeAcquisitionError } from '../../../../claude/structured/lifecycle/claude-structured-session-close'
import { codexConnectionOpener } from '../../../../codex/structured/acquisition/codex-structured-connection-opener'
import { closeFailedCodexAcquisition } from '../../../../codex/structured/acquisition/codex-structured-acquisition-lifecycle'
import { KILO_LAUNCH_SPEC } from '../../../../kilo/kilo-acp-launch-spec'
import { FakeAcpChild } from '../../../../acp/process/testing/acp-scripted-connection.test-fixture'
import { acquireAcpStructuredSession } from '../../../../acp/session/acp-structured-acquire'
import { failedAcquisitionSettlement } from '../../acquisition/structured-agent-session-failed-create-refusal'
import { retryableAgentSessionAcquisition } from '../../startup/structured-agent-session-start-failure'
import { isAgentSessionPreSpawnError } from '../../providers/structured-agent-session-adapter-errors'
import type { StructuredAgentSessionAdapter } from '../../providers/structured-agent-session-adapter'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { INSTANCE } from './provider-relay-kept-run.test-fixture'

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

// A start refused beside a possibly running predecessor, with no route to its daemon: each
// provider passes the refusal on as one that proves no exit and is never retried on its own, and
// the host leaves the chat unheld so the person can send again once that agent stops.

const WORDING = { record: null, newSession: false }
const CLAUDE_LAUNCH: ClaudeStreamJsonLaunch = {
  pathToClaudeCodeExecutable: 'claude',
  options: {},
  cwd: '/'
}
/** Stands for the agent's spawn: reached only once the start is allowed. */
const SPAWNED = new Error('the agent would spawn here')
const folders: string[] = []

afterEach(async () => {
  vi.mocked(probeAgentSessionProcessIdentity).mockReset()
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/** No route; this process records runs, and the run gate can't prove the last one over. */
function unprovenPredecessor() {
  installProviderRelayRecords({ get: () => null, list: () => [] })
  installProviderRelayRunGate(async () => 'unknown')
}

function expectUnprovenRefusal(error: unknown) {
  expect(error).toBeInstanceOf(Error)
  expect(failedAcquisitionSettlement(error, WORDING).exitProof).toBe('unproven')
  expect(retryableAgentSessionAcquisition(error)).toBe(false)
}

/** Claude's real open of a chat: its kept-agent reattach first, then (allowed) its spawn. */
async function openClaude(sessionId: string): Promise<unknown> {
  const open = claudeChatConnectionOpener(sessionId, async () => {
    throw SPAWNED
  })
  return open(CLAUDE_LAUNCH, {}).then(
    () => null,
    (error: unknown) => error
  )
}

it('Claude passes on a refused start as unproven and not to be retried', async () => {
  unprovenPredecessor()
  const refused = await openClaude(SESSION)
  expect(refused).toBeInstanceOf(KeptProviderRelayUnreachableError)
  // The adapter's own handling of a failed acquisition with no connection to close.
  const passedOn = await resolveClaudeAcquisitionError({
    error: refused,
    sessionId: SESSION,
    sessions: new Map(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an attempt that never connected reads nothing else
    attempt: {} as never,
    translator: null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no prompt was ever raised, so none is cleared
    prompts: {} as never,
    releaseAcquisition: () => {}
  })
  expect(passedOn).toBe(refused)
  expectUnprovenRefusal(passedOn)
})

it('Codex passes on a refused start as unproven and not to be retried', async () => {
  unprovenPredecessor()
  const open = codexConnectionOpener({ sharedServers: () => false }, SESSION, {}, {}, 'linux')
  const refused = await open({ command: 'orca-test-no-such-codex', args: [], cwd: '/' }, {}).then(
    () => null,
    (error: unknown) => error
  )
  expect(refused).toBeInstanceOf(KeptProviderRelayUnreachableError)
  const passedOn = await closeFailedCodexAcquisition({
    sessionId: SESSION,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an attempt with no connection closes at once
    registry: { closeFailedAttempt: async () => true } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an attempt that never connected
    attempt: { window: { connection: undefined } } as never,
    cause: refused,
    dispose: () => {}
  }).catch((error: unknown) => error)
  expect(passedOn).toBe(refused)
  expectUnprovenRefusal(passedOn)
})

it('ACP passes on a refused start as unproven and not to be retried', async () => {
  unprovenPredecessor()
  const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-unrouted-acp-'))
  folders.push(dataDirectory)
  const connected: FakeAcpChild[] = []
  const deps = {
    spec: KILO_LAUNCH_SPEC,
    resolveLaunch: async () => ({
      spec: KILO_LAUNCH_SPEC,
      command: 'agent',
      prefixArgs: [],
      args: ['acp'],
      cwd: dataDirectory,
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: null
    }),
    dataDirectory,
    connect: (spawn: never, options: never) => {
      const child = new FakeAcpChild(spawn, options)
      connected.push(child)
      return child
    },
    readProcessStartTime: async () => 1
  }
  const acquire = {
    acquire: {
      identity: { sessionId: SESSION },
      fence: 1,
      spawnToken: 'token',
      events: { tryAppendTransition: () => ({ accepted: true }) }
    },
    deps,
    generation: 'g1',
    abandoned: () => false,
    track: () => {},
    onExit: () => {},
    onConnectionLost: () => {},
    onSettled: () => {},
    forceClose: async () => true,
    interrupt: async () => true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused acquire reads only these fields
  const refused = await acquireAcpStructuredSession(acquire as never).then(
    () => null,
    (error: unknown) => error
  )
  // No agent process was connected: the refusal came before any spawn.
  expect(connected).toEqual([])
  expect(isAgentSessionPreSpawnError(refused)).toBe(true)
  expectUnprovenRefusal(refused)
})

it.skipIf(process.platform === 'win32')(
  'every send beside a run that may still be going is refused until that run is proven over',
  async () => {
    const attempts: string[] = []
    // Claude's real open runs ahead of each start; only an allowed one reaches the provider.
    const wrapAdapter = (
      scripted: StructuredAgentSessionAdapter
    ): StructuredAgentSessionAdapter => ({
      ...scripted,
      acquire: async (input) => {
        attempts.push(input.identity.sessionId)
        const opened = await openClaude(input.identity.sessionId)
        if (opened !== SPAWNED) {
          throw opened
        }
        if (attempts.length === 1) {
          // The chat's first run went to a daemon, as a relayed spawn records it; no route reaches it now.
          setProviderRelayRunPlacement(input.identity.sessionId, {
            kind: 'relayed',
            relayId: 'r-1',
            daemon: { instance: INSTANCE, pid: 7, startedAtMs: 1 }
          })
        }
        return scripted.acquire(input)
      }
    })
    const rig = await createQueuedMessageTestRig({
      restartable: true,
      probeOwner: async () => ({ outcome: 'pid-absent' }),
      wrapAdapter
    })
    try {
      // A restarted app holds no agent for the chat, so each send starts one.
      await rig.quitRestartHostProcess()
      const fence = () => rig.store.getRecord(SESSION)!.lease.runtimeFence
      const spawnsBefore = rig.starts.mock.calls.length
      const attemptsBefore = attempts.length
      // The run's agent still answers to its identity.
      vi.mocked(probeAgentSessionProcessIdentity).mockResolvedValue({
        outcome: 'identity-matched',
        matchedOn: ['spawn-token']
      })
      for (let send = 1; send <= 3; send += 1) {
        const { id, result } = rig.send(`Refused message ${send}.`, undefined, { fence: fence() })
        expect(await result).toMatchObject({ ok: true })
        await eventually(async () => expect((await rig.submission(id))?.rejection).toBeDefined())
        // One start per send, refused before any spawn: nothing retried it on its own.
        expect(attempts).toHaveLength(attemptsBefore + send)
        expect(rig.starts.mock.calls.length).toBe(spawnsBefore)
        // Settled as unproven: the lease is free for the next send, with no death recorded.
        const { lease } = rig.store.getRecord(SESSION)!
        expect(lease.claimStatus).toBe('released')
        expect(lease.reservedSpawnToken).toBeNull()
        expect(lease.deathEvidence).toBeNull()
        expect(providerRelayRunUnknown(SESSION)).toBe(false)
      }
      // The agent has exited: the next send starts the chat once.
      vi.mocked(probeAgentSessionProcessIdentity).mockResolvedValue({ outcome: 'pid-absent' })
      const { id, result } = rig.send('The run is over now.', undefined, { fence: fence() })
      expect(await result).toMatchObject({ ok: true })
      await eventually(async () => expect((await rig.submission(id))?.handedOverAt).toBeDefined())
      expect(attempts).toHaveLength(attemptsBefore + 4)
      expect(rig.starts.mock.calls.length).toBe(spawnsBefore + 1)
    } finally {
      await rig.dispose()
    }
  }
)
