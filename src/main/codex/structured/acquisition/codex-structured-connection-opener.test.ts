import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  installProviderRelayRoute,
  installProviderRelayRunGate,
  KeptProviderRelayUnreachableError
} from '../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import {
  pinProviderRelayFront,
  takeProviderRelayFrontPin,
  takeProviderRelayFrontRefused
} from '../../../provider-relay/provider-relay-front-pins'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { readTestJournalSnapshot } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  hostTestAttachParams
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { createStructuredAgentSessionOwnerProbe } from '../../../runtime/agent-session/ownership/structured-agent-session-owner-probe'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { spawnCodexAppServerConnection } from '../../app-server/codex-app-server-connection'
import { CODEX_STRUCTURED_AGENT } from '../launch/codex-structured-agent-definition'
import { CodexStructuredSessionAdapter } from '../session-lifecycle/codex-structured-session-adapter'
import { codexConnectionOpener } from './codex-structured-connection-opener'

// With no route to a daemon, the sharing setting alone picks how a chat opens, and the proof that
// its last relayed run is over is asked once, on whichever path that is.

const SESSION = 'codex-chat'
const folders: string[] = []
// A pooled run's placement: its shared server under a daemon start, and this chat's lease tag.
const pooledRun = {
  sessionId: SESSION,
  provider: 'codex',
  location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
  lastRunPlacement: {
    fence: 2,
    kind: 'relayed',
    relayId: 'pool-relay',
    daemon: { instance: 'start-a', pid: 7, startedAtMs: 1 },
    agent: { hostId: LOCAL_EXECUTION_HOST_ID, pid: 8, processStartTimeMs: 1, spawnToken: 't' },
    workload: 'lease-1'
  }
}

const POOL_OPENED = 'a shared server was opened'
/** How often the run gate was asked since the last `opener`. */
let gateAsks = 0

function opener(
  verdicts: ('unknown' | 'gone')[],
  pooled: boolean,
  platform: NodeJS.Platform = 'linux'
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the opener reads only the record's run placement
  installProviderRelayRecords({ get: () => pooledRun as never, list: () => [] })
  gateAsks = 0
  installProviderRelayRunGate(async () => {
    gateAsks += 1
    const verdict = verdicts.shift()
    if (!verdict) {
      throw new Error('the run gate was asked more often than this open allows')
    }
    return verdict
  })
  const pool = {
    open: async () => {
      throw new Error(POOL_OPENED)
    }
  }
  return codexConnectionOpener(
    { sharedServers: () => pooled },
    SESSION,
    {},
    {},
    platform,
    () => pool
  )
}

/**
 * Opens the chat's app-server with its own launch: a process that leaves a mark and exits.
 * `started` is whether that launch ran; `outcome` is the refusal or failure, or the connection.
 */
async function openWith(
  open: ReturnType<typeof opener>
): Promise<{ started: boolean; outcome: unknown }> {
  const folder = mkdtempSync(join(tmpdir(), 'orca-codex-own-launch-'))
  folders.push(folder)
  const mark = join(folder, 'started')
  const ownLaunch = {
    command: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(mark)}, '')`],
    cwd: folder
  }
  const outcome = await open(ownLaunch, {}).then(
    async (connection) => {
      // Its close waits for the process to exit, so its mark is down by then.
      await connection.close()
      return connection
    },
    (error: unknown) => error
  )
  return { started: existsSync(mark), outcome }
}

afterEach(() => {
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  installProviderRelayRecords(null)
  takeProviderRelayFrontPin(SESSION)
  takeProviderRelayFrontRefused(SESSION)
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

it('a pooled chat whose last run may still run opens no shared server', async () => {
  const open = opener(['unknown'], true)
  const { started, outcome } = await openWith(open)
  expect(outcome).toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(started).toBe(false)
  expect(gateAsks).toBe(1)
})

it('a chat no longer pooled never falls back to the pool, before or after its run is over', async () => {
  const open = opener(['unknown', 'gone'], false)
  const refused = await openWith(open)
  expect(refused.outcome).toBeInstanceOf(KeptProviderRelayUnreachableError)
  expect(refused.started).toBe(false)
  expect(gateAsks).toBe(1)
  // Proven gone: its own app-server launch runs, and it gets that app-server's connection.
  const opened = await openWith(open)
  expect(opened.started).toBe(true)
  expect(opened.outcome).toMatchObject({ closed: true, closeResult: { root: 'exited' } })
  expect(gateAsks).toBe(2)
})

it("a launch given a daemon start's front still refuses to run outside it", async () => {
  pinProviderRelayFront(SESSION, 'start-a')
  const open = opener(['gone'], true)
  const { started, outcome } = await openWith(open)
  expect(outcome).toMatchObject({ message: 'agent_tool_front_moved' })
  expect(started).toBe(false)
  expect(gateAsks).toBe(1)
})

it('keeps what Codex reported when opening its chat is cancelled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-cancelled-open-'))
  folders.push(root)
  const stub = join(root, 'stub.cjs')
  writeFileSync(
    stub,
    `const send = (message) => console.log(JSON.stringify(message))
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { userAgent: 'stub/0.0.0' } })
  if (method === 'thread/start') {
    send({ method: 'configWarning', params: { summary: 'config.toml is invalid' } })
  }
})`
  )
  const warned = Promise.withResolvers<void>()
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      command: process.execPath,
      args: [stub],
      cwd: root,
      codexHome: root,
      resumeThreadId: null
    }),
    openConnection: (launch, handlers = {}) =>
      spawnCodexAppServerConnection(launch, {
        ...handlers,
        onNotification: (method, params) => {
          handlers.onNotification?.(method, params)
          warned.resolve()
        }
      }),
    sharedServers: () => false
  })
  const host = new StructuredAgentSessionHost({
    agents: new StructuredAgentRegistry([{ definition: CODEX_STRUCTURED_AGENT, adapter }]),
    checkpointFolder: (_location, folder) => folder,
    logger: createStructuredAgentSessionLogger(),
    store: await openTestAgentSessionRecordStore(root),
    adapter,
    journalDatabase: await openTestAgentSessionDatabase(root),
    now: () => HOST_TEST_NOW,
    claimKeyId: 'cancelled-open-key',
    probeOwner: createStructuredAgentSessionOwnerProbe('local', async () => ({
      outcome: 'pid-absent'
    }))
  })
  try {
    const attached = await host.attach(
      { callerKey: 'desktop:cancelled-open' },
      hostTestAttachParams(null, {
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: `folder:${root}`,
          workspaceKind: 'folder'
        },
        accountHome: { variable: 'CODEX_HOME', path: root },
        providerHandle: undefined
      })
    )
    expect(attached).toMatchObject({ ok: true })
    await warned.promise
    await host.close(HOST_TEST_SESSION, 'user-close')
    const { items } = await readTestJournalSnapshot(
      (await host.conversation(HOST_TEST_SESSION))!.journal
    )
    expect(items.map(({ body }) => 'text' in body && body.text)).toContain('config.toml is invalid')
  } finally {
    await host.close(HOST_TEST_SESSION, 'user-close')
    await closeTestAgentSessionDatabase(root)
  }
})
