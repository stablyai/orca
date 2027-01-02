import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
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
const cleanups: (() => Promise<void>)[] = []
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

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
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

const STARTUP_OUTPUT_STUB = `
const fs = require('node:fs')
const rl = require('node:readline').createInterface({ input: process.stdin })
const mode = process.env.STARTUP_MODE
const send = (msg) => fs.writeSync(1, JSON.stringify(msg) + '\\n')
const delta = (text) => send({ method: 'item/agentMessage/delta', params: { threadId: 't-start', turnId: 'turn-1', itemId: 'msg-1', delta: text } })
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') return send({ id: msg.id, result: { userAgent: 'stub/0.0.0' } })
  if (msg.method !== 'thread/start') return
  send({ method: 'turn/started', params: { threadId: 't-start', turn: { id: 'turn-1', status: 'inProgress' } } })
  if (mode === 'cancel') return delta('saved before cancel')
  delta('saved before crash')
  fs.writeSync(2, 'fatal startup crash\\n')
  process.exit(1)
})
rl.on('close', () => { if (mode === 'cancel') delta(' and tail'); process.exit(0) })
`

const localFolder = (root: string) => ({
  executionHostId: 'local' as const,
  wslDistro: null,
  workspaceId: `folder:${root}`,
  workspaceKind: 'folder' as const
})

async function startCodexStartupChat(mode: 'cancel' | 'exit') {
  const root = mkdtempSync(join(tmpdir(), `orca-codex-startup-${mode}-`))
  folders.push(root)
  const stub = join(root, 'stub.cjs')
  writeFileSync(stub, STARTUP_OUTPUT_STUB)
  const outputBuffered = Promise.withResolvers<void>()
  const ended = Promise.withResolvers<{ reason: string; settled: Promise<void> }>()
  let host!: StructuredAgentSessionHost
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      command: process.execPath,
      args: [stub],
      cwd: root,
      codexHome: root,
      resumeThreadId: null,
      env: { STARTUP_MODE: mode }
    }),
    openConnection: (launch, handlers = {}) =>
      spawnCodexAppServerConnection(launch, {
        ...handlers,
        onNotification: (method, params) => {
          handlers.onNotification?.(method, params)
          if (method === 'item/agentMessage/delta') {
            outputBuffered.resolve()
          }
        }
      }),
    onEvent: (event) => {
      if (event.type === 'ended' && 'fence' in event) {
        ended.resolve({ reason: event.reason, settled: host.handleAdapterEvent(event) })
      }
    },
    sharedServers: () => false
  })
  host = new StructuredAgentSessionHost({
    agents: new StructuredAgentRegistry([{ definition: CODEX_STRUCTURED_AGENT, adapter }]),
    checkpointFolder: (_location, folder) => folder,
    logger: createStructuredAgentSessionLogger(),
    store: await openTestAgentSessionRecordStore(root),
    adapter,
    journalDatabase: await openTestAgentSessionDatabase(root),
    now: () => HOST_TEST_NOW,
    claimKeyId: `startup-${mode}-key`,
    probeOwner: createStructuredAgentSessionOwnerProbe('local', async () => ({
      outcome: 'pid-absent'
    }))
  })
  cleanups.push(async () => {
    await host.close(HOST_TEST_SESSION, 'user-close')
    await closeTestAgentSessionDatabase(root)
  })
  const params = hostTestAttachParams(null, {
    location: localFolder(root),
    accountHome: { variable: 'CODEX_HOME', path: root },
    providerHandle: undefined
  })
  expect(await host.attach({ callerKey: `desktop:${mode}` }, params)).toMatchObject({ ok: true })
  const readAssistantText = async (): Promise<string[]> => {
    const { items } = await readTestJournalSnapshot(
      (await host.conversation(HOST_TEST_SESSION))!.journal
    )
    return items.flatMap(({ body }) =>
      body.kind === 'message' && body.role === 'assistant'
        ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
        : []
    )
  }
  return { outputBuffered: outputBuffered.promise, ended: ended.promise, host, readAssistantText }
}

it('keeps startup output in the journal when opening a Codex chat is cancelled', async () => {
  const chat = await startCodexStartupChat('cancel')
  await chat.outputBuffered
  await chat.host.close(HOST_TEST_SESSION, 'user-close')
  expect(await chat.readAssistantText()).toEqual(['saved before cancel and tail'])
})

it('keeps startup output and the exit diagnostic when Codex exits during open', async () => {
  const chat = await startCodexStartupChat('exit')
  const end = await chat.ended
  await end.settled
  expect(await chat.readAssistantText()).toEqual(['saved before crash'])
  expect(end.reason).toContain('fatal startup crash')
})

it('keeps the real startup diagnostic when Codex exits before stdout drains', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-startup-diag-'))
  folders.push(root)
  // Exercise the unsupervised child-process path where exit arrives before stdout EOF.
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  // Grandchild holds stdout open until stdin closes, with zero wall-clock timers.
  const holdStdout = "process.stdin.on('end', () => process.exit(0)); process.stdin.resume()"
  const script = [
    `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(holdStdout)}], { stdio: [0, 1, 'ignore'] }).unref()`,
    `require('node:fs').writeSync(2, "error: unrecognized subcommand 'app-server'\\n")`,
    `process.exit(2)`
  ].join('; ')
  const closed = Promise.withResolvers<void>()
  let releaseStdout: (() => void) | undefined
  cleanups.push(async () => releaseStdout?.())
  const adapter = new CodexStructuredSessionAdapter({
    resolveLaunch: async () => ({
      command: process.execPath,
      args: ['-e', script],
      cwd: root,
      codexHome: root,
      resumeThreadId: null
    }),
    openConnection: (launch, handlers = {}) =>
      spawnCodexAppServerConnection(
        launch,
        {
          ...handlers,
          sharedServer: true,
          onClose: (error) => {
            handlers.onClose?.(error)
            closed.resolve()
          },
          onSpawned: async (pid) => {
            await closed.promise
            await handlers.onSpawned?.(pid)
          }
        },
        (spec) => {
          const child = spawnProcess(spec)
          releaseStdout = () => child.stdin?.end()
          return child
        }
      ),
    readProcessStartTime: async () => {
      queueMicrotask(() => setImmediate(() => releaseStdout?.()))
      return HOST_TEST_NOW
    },
    sharedServers: () => false
  })
  const error = await adapter
    .acquire({
      identity: {
        sessionId: SESSION,
        workspaceId: `folder:${root}`,
        hostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'codex',
        providerHandle: null
      },
      fence: 1,
      spawnToken: 'startup-diag-token',
      launch: {
        location: localFolder(root),
        launchDirectory: root,
        accountHome: { variable: 'CODEX_HOME', path: root }
      }
    })
    .catch((caught: unknown) => caught)
  expect(error).toBeInstanceOf(Error)
  expect(String(error)).toContain("unrecognized subcommand 'app-server'")
  expect(String(error)).not.toContain('exited while being acquired')
})
