// @orca-isolated-worker: quit is process-wide and never ends, so this file keeps its own worker.
import { afterEach, expect, it, vi } from 'vitest'
import {
  beginProviderRelayQuit,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  KeptProviderRelayUnreachableError,
  providerRelayRunLiveness
} from '../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import { providerOutcomeLost } from '../../../provider-process/provider-process-exit-status'
import { readProcessStartTimeMs } from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  INSTANCE,
  daemon
} from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { codexConnectionOpener } from '../../structured/acquisition/codex-structured-connection-opener'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { launch, withKnownVersion } from './codex-shared-server-pool-fixture'
import {
  leavingChat,
  resetScriptedRelays,
  settleTurns,
  type LeavingChat
} from './codex-shared-server-relayed.test-fixture'

vi.mock('../codex-app-server-relay', async (original) =>
  (await import('./codex-shared-server-relayed.test-fixture')).withScriptedRelay(await original())
)

// Quit hands a shared server to its daemon with chats still on it. An exit its connection
// reports from then on is no observation of the server, so a chat still leaving it keeps its run.
// (The same chat leaving a server whose exit was observed ends its part: see the hand-back tests.)

const chats: LeavingChat[] = []
afterEach(async () => {
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  resetScriptedRelays()
  vi.restoreAllMocks()
  await Promise.all(chats.splice(0).map((leaving) => leaving.dispose()))
})

it.skipIf(process.platform === 'win32')(
  "a write failing once quit handed the server off keeps the leaving chat's run, and its next open waits",
  async () => {
    // The run's daemon start still runs (this process), so only its own word could end the run.
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const chat = await leavingChat({
      bStays: true,
      runDaemon: { instance: INSTANCE, pid: process.pid, startedAtMs },
      acquiredProcess: { pid: process.pid, processStartTimeMs: startedAtMs }
    })
    chats.push(chat)
    // Quit reads the server's open work before handing it off; its last read is answered late.
    const lastRead = Promise.withResolvers<void>()
    let reads = 0
    chat.relay.replyAfter = (method) =>
      method === 'thread/loaded/list' && ++reads === 2 ? lastRead.promise : undefined
    beginProviderRelayQuit()
    const handing = chat.server.keep.detachForQuit(chat.leaseB)
    await vi.waitFor(() => expect(reads).toBe(2))
    // A write enters while the server is still attached, and is still in flight at the hand-off.
    const write = Promise.withResolvers<void>()
    chat.relay.heldWrites.set('thread/read', write)
    const read = chat.server.physicalConnection!.request(
      'thread/read',
      { threadId: 't' },
      { timeoutMs: null }
    )
    read.catch(() => {})
    await settleTurns()
    lastRead.resolve()
    await handing
    await vi.waitFor(() => expect(chat.relay.child.handedOff).toBe(true))
    // The detach waits on that write; it fails only now.
    write.reject(new Error('the relay stream closed'))
    await vi.waitFor(() => expect(chat.exits).toHaveBeenCalled())
    // The one exit the server hears is unmarked, and no hand-back to its daemon is under way.
    expect(chat.exits.mock.calls.map(([error]) => providerOutcomeLost(error))).toEqual([false])
    expect(chat.server.keep.toDaemon).toBe(false)
    await chat.finishRelease()
    chat.expectRunKept()

    // The chat's next open asks the run's daemon start, which can't answer: nothing is opened.
    const busy = daemon(INSTANCE, () => 'busy')
    installProviderRelayRoute({
      current: async () => busy,
      all: async () => [busy],
      appVersion: 'test',
      idleStopMs: () => null
    })
    installProviderRelayRunGate(async (chatKey) => {
      const record = chat.store.getRecord(chatKey)
      return record ? providerRelayRunLiveness(record, { fresh: true }) : 'gone'
    })
    const pool = withKnownVersion(new CodexSharedServerPool(undefined, async () => true))
    const open = codexConnectionOpener(
      { sharedServers: () => true },
      SESSION,
      {},
      {},
      'linux',
      () => pool
    )
    const refused = await open(launch(), {}).then(
      () => null,
      (error: unknown) => error
    )
    expect(refused).toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(refused).toMatchObject({ chatKey: SESSION })
  }
)
