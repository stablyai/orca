import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  installProviderRelayRunGate,
  KeptProviderRelayUnreachableError,
  providerRelayRunUnknown
} from '../../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../../provider-relay/provider-relay-placed-records'
import { providerDiagnosticOf } from '../../../../../shared/agent-session/failures/agent-session-failure'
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
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// A start refused beside a possibly running predecessor, with no route to its daemon: each
// provider passes the refusal on as one that proves no exit and is never retried on its own, and
// the host leaves the chat unheld so the person can send again once that agent stops.

const UNROUTED_DETAIL =
  "This chat's agent may still be running from an earlier session. Send again once it stops."
const WORDING = { record: null, newSession: false }
const folders: string[] = []

afterEach(async () => {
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
  expect(providerDiagnosticOf(error)?.text).toBe(UNROUTED_DETAIL)
  expect(failedAcquisitionSettlement(error, WORDING).exitProof).toBe('unproven')
  expect(retryableAgentSessionAcquisition(error)).toBe(false)
}

async function claudeRefusal(): Promise<unknown> {
  const spawned = vi.fn()
  const open = claudeChatConnectionOpener(SESSION, async () => {
    spawned()
    throw new Error('spawned')
  })
  const refused = await open(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused open reads only these fields
    { pathToClaudeCodeExecutable: 'claude', options: {}, cwd: process.cwd() } as never,
    {}
  ).then(
    () => null,
    (error: unknown) => error
  )
  expect(spawned).not.toHaveBeenCalled()
  // The adapter's own handling of a failed acquisition with no connection to close.
  return resolveClaudeAcquisitionError({
    error: refused,
    sessionId: SESSION,
    sessions: new Map(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an attempt that never connected
    attempt: {} as never,
    translator: null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no prompt was ever raised
    prompts: {} as never,
    releaseAcquisition: () => {}
  })
}

it('Claude passes on a refused start as unproven and not to be retried', async () => {
  unprovenPredecessor()
  const error = await claudeRefusal()
  expect(error).toBeInstanceOf(KeptProviderRelayUnreachableError)
  expectUnprovenRefusal(error)
})

it('Codex passes on a refused start as unproven and not to be retried', async () => {
  unprovenPredecessor()
  const open = codexConnectionOpener({ sharedServers: () => false }, SESSION, {}, {}, 'linux')
  const refused = await open({ command: 'orca-test-no-such-codex', args: [], cwd: '/' }, {}).then(
    () => null,
    (error: unknown) => error
  )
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
  const connect = vi.fn((spawn: never, options: never) => new FakeAcpChild(spawn, options))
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
    connect,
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
  expect(connect).not.toHaveBeenCalled()
  expect(isAgentSessionPreSpawnError(refused)).toBe(true)
  expectUnprovenRefusal(refused)
})

it('each refused start leaves the chat unheld, nothing retries it, and the next start runs', async () => {
  unprovenPredecessor()
  const refusal = await claudeRefusal()
  if (!(refusal instanceof Error)) {
    throw new Error('the start was not refused')
  }
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' })
  })
  try {
    // A host start of this app has no agent yet: each send starts one.
    await rig.quitRestartHostProcess()
    const fence = () => rig.store.getRecord(SESSION)!.lease.runtimeFence
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const starts = rig.starts.mock.calls.length
      rig.failNextStart(refusal)
      const { id, result } = rig.send(`Refused message ${attempt}.`, undefined, { fence: fence() })
      expect(await result).toMatchObject({ ok: true })
      await eventually(async () => expect((await rig.submission(id))?.rejection).toBeDefined())
      expect(JSON.stringify((await rig.submission(id))?.rejection)).toContain(UNROUTED_DETAIL)
      expect(rig.starts.mock.calls.length).toBe(starts + 1)
      const lease = rig.store.getRecord(SESSION)!.lease
      expect(lease.claimStatus).toBe('released')
      expect(lease.reservedSpawnToken).toBeNull()
      expect(providerRelayRunUnknown(SESSION)).toBe(false)
    }
    const starts = rig.starts.mock.calls.length
    const { id, result } = rig.send('The run is over now.', undefined, { fence: fence() })
    expect(await result).toMatchObject({ ok: true })
    await eventually(async () => expect((await rig.submission(id))?.handedOverAt).toBeDefined())
    expect(rig.starts.mock.calls.length).toBe(starts + 1)
  } finally {
    await rig.dispose()
  }
})
