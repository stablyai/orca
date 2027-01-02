import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it } from 'vitest'
import {
  claudeLaunchToolsKey,
  claudeRelayKeepFor
} from '../../../../claude/relay/claude-relay-kept-mode'
import { ClaudeStructuredSessionAdapter } from '../../../../claude/structured/claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../../../../claude/structured/launch/claude-structured-launch-resolution'
import { ProviderRelayHost } from '../../../../daemon/provider-relay/provider-relay-host'
import { answerProviderRelayRequest } from '../../../../daemon/provider-relay/provider-relay-requests'
import type { DaemonClient } from '../../../../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../../../../daemon/transport/client/daemon-client-listener-registry'
import type { ManagedProviderProcess } from '../../../../provider-process/managed-provider-process'
import {
  forgetProviderRelayRunVerdict,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  providerRelayRunLiveness
} from '../../../../provider-relay/app-provider-relays'
import { forgetListedProviderRelayChat } from '../../../../provider-relay/provider-relay-launch-inventory'
import { structuredClaudeLifecycleEvent } from '../../../../runtime/agent-session/installation/structured-claude-runtime-adapter'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { HOST_TEST_THREAD as THREAD } from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// Real host, real Claude adapter and the daemon's real relay, so Claude outlives an Orca restart and
// its unread lines replay; only Claude's process is scripted.

type Frame = Record<string, unknown>

const INSTANCE = 'daemon-start-a'
/** This process remembers each chat it handed over at a quit, so every case has its own. */
let chats = 0
let SESSION = ''

let rig: QueuedMessageTestRig | undefined
let relays: ProviderRelayHost | undefined
let relayDir: string | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
  installProviderRelayRunGate(null)
  installProviderRelayRoute(null)
  await relays?.dispose()
  relays = undefined
  forgetListedProviderRelayChat(SESSION)
  forgetProviderRelayRunVerdict(SESSION)
  if (relayDir) {
    await rm(relayDir, { recursive: true, force: true })
  }
})

/** Claude's process: it answers control requests, and turns wait for the case to write them. */
function scriptedClaude() {
  const child = Object.assign(new EventEmitter(), {
    pid: process.pid,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  const sent: Frame[] = []
  const write = (frame: Frame) => child.stdout.write(`${JSON.stringify(frame)}\n`)
  let buffer = ''
  child.stdin.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines.filter(Boolean)) {
      const message: Frame = JSON.parse(line)
      if (message.type === 'control_request') {
        const response = { applied: { model: 'claude-sonnet-5-5', effort: null } }
        write({
          type: 'control_response',
          response: { subtype: 'success', request_id: message.request_id, response }
        })
      } else if (message.type === 'user') {
        sent.push(message)
      }
    }
  })
  const exit = Promise.withResolvers<void>()
  const live = { root: 'exited', tree: 'exited' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay uses only these ManagedProviderProcess members
  const managed = {
    child,
    supervised: false,
    processless: false,
    rootVerdict: 'live',
    rootExitObserved: false,
    lastCloseResult: null,
    exitStatus: null,
    exitPromise: exit.promise,
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => '',
    onExit: () => {},
    terminateTree: async () => live,
    close: async () => live,
    closeWriter: async () => live
  } as unknown as ManagedProviderProcess
  let frames = 0
  return {
    managed,
    sent,
    emit: (frame: Frame) =>
      write({ session_id: THREAD, parent_tool_use_id: null, uuid: `frame-${++frames}`, ...frame })
  }
}

/** The app's connection to the daemon that runs `host`. */
function daemonClient(host: ProviderRelayHost, clientId: string): DaemonClient {
  const listeners = new Set<(raw: unknown) => void>()
  const stream = new PassThrough()
  let buffer = ''
  stream.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    lines.filter(Boolean).forEach((line) => {
      const event: unknown = JSON.parse(line)
      listeners.forEach((listener) => listener(event))
    })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay answers read only these client members
  const connected = {
    clientId,
    authenticatedPairEstablished: true,
    controlSocket: stream,
    streamSocket: stream
  } as unknown as Parameters<typeof answerProviderRelayRequest>[1]
  const raw = {
    connectedListeners: new DaemonClientListeners<() => void>(),
    isConnected: () => true,
    ensureConnected: async () => {},
    ensureConnectedWithin: async () => {},
    getAuthenticatedConnectionGeneration: () => 1,
    getDaemonIdentity: () => ({
      providerRelay: true,
      providerRelayKeep: true,
      pid: process.pid,
      startedAtMs: 1,
      launchNonce: INSTANCE
    }),
    onEvent: (listener: (raw: unknown) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onConnectionClosed: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: unknown) =>
      answerProviderRelayRequest(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the channel built this request
        { id: `request-${type}`, type, payload } as never,
        connected,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: compared to the client's own socket only
        stream as never,
        host
      )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these are the client members a relay channel uses
  return raw as unknown as DaemonClient
}

/** A Claude chat whose agent runs under the daemon, so each `restart` reattaches it. */
async function keptChat() {
  const claude = scriptedClaude()
  SESSION = `kept-chat-${++chats}`
  relayDir = await mkdtemp(join(tmpdir(), 'orca-kept-late-echo-'))
  const directory = relayDir
  relays = new ProviderRelayHost({
    runtimeDir: directory,
    appVersion: 'test',
    entryPath: null,
    platform: 'linux',
    daemonInstance: INSTANCE,
    acceptsWork: () => true,
    onLiveCountChanged: () => {},
    log: () => {},
    prepareDirectory: async () => ({
      directory,
      spawn: () => claude.managed,
      reaper: () => ({
        capture: async () => {},
        reap: async () => 'exited',
        treeVerdict: 'exited',
        forcedReapAttempted: false
      })
    })
  })
  const spawned = await relays.spawn(
    {
      command: '/usr/bin/claude',
      args: [],
      cwd: directory,
      env: {},
      ownerExecutable: '/usr/local/bin/orca-provider-exec'
    },
    SESSION,
    undefined,
    'claude-code',
    claudeRelayKeepFor([], await claudeLaunchToolsKey(undefined), true)
  )
  if (!('relayId' in spawned)) {
    throw new Error('expected a relay')
  }
  const { relayId } = spawned
  const connectApp = (clientId: string) => {
    const client = daemonClient(relays!, clientId)
    installProviderRelayRoute({
      appVersion: 'test',
      idleStopMs: () => null,
      current: async () => client,
      all: async () => [client]
    })
    installProviderRelayRunGate(() =>
      providerRelayRunLiveness(
        {
          sessionId: SESSION,
          provider: 'claude',
          location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
          lastRunPlacement: {
            fence: 1,
            kind: 'relayed',
            relayId,
            daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 },
            agent: {
              hostId: LOCAL_EXECUTION_HOST_ID,
              pid: process.pid,
              processStartTimeMs: 1,
              spawnToken: 'spawn-1'
            }
          }
        },
        { fresh: true }
      )
    )
  }
  let starts = 0
  const newAdapter = () =>
    new ClaudeStructuredSessionAdapter({
      resolveLaunch: async () => ({
        pathToClaudeCodeExecutable: '/usr/local/bin/claude',
        options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: THREAD },
        cwd: directory,
        claudeConfigDir: '/private-fixture/claude',
        providerSessionId: THREAD,
        resumeLeafUuid: null,
        resumesTranscript: false,
        cliFlag: async () => 'supported',
        continuesChain: starts++ > 0
      }),
      onEvent: (event) => {
        const lifecycle = structuredClaudeLifecycleEvent(event)
        if (lifecycle) {
          void rig?.host.handleAdapterEvent(lifecycle)
        }
      },
      onDispatchSettledLate: (settlement) => {
        void rig?.host.mutations.settleLateDispatch(settlement).catch(() => {})
      },
      openConnection: async () => {
        throw new Error('a second Claude started beside the kept one')
      }
    })
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    sessionId: SESSION,
    hostDeps: {
      get adapter() {
        return newAdapter()
      }
    },
    beforeAttach: () => connectApp('app-1')
  })
  const current = rig
  const ready = () =>
    eventually(() =>
      expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
  /** The app read, saved and acked every line Claude wrote. */
  const saved = () =>
    eventually(async () => {
      await setImmediate()
      const [listed] = relays!.list([relayId]).relays
      expect(listed!.ackedSeq).toBe(listed!.nextSeq - 1)
    })
  await ready()
  return {
    claude,
    current,
    saved,
    /** Orca quits (or dies without telling the daemon what is open), Claude goes on, and the next
     *  launch reattaches it. */
    restart: async ({ crash = false, away = () => {} }: { crash?: boolean; away?: () => void }) => {
      await (crash ? relays!.detach('app-1', relayId) : current.host.flushAllStreamedEvents())
      away()
      await setImmediate()
      await current.crashRestartHostFromDisk()
      connectApp('app-2')
      await current.host.history({ sessionId: SESSION, direction: 'tail' })
      const { sessions } = current.host.collaboratorsForTests()
      await current.host.mutations.reattachKept(SESSION, sessions.get(SESSION)!, () => true)
      await ready()
    },
    turns: async () => {
      const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
      return (page.ok ? page.page.items : []).flatMap(
        ({ body }) => readAgentJournalTurn(body) ?? []
      )
    }
  }
}

type Chat = Awaited<ReturnType<typeof keptChat>>

const init = { type: 'system', subtype: 'init', model: 'claude-sonnet-5-5' }
const says = (text: string) => ({
  type: 'assistant',
  message: { id: `m-${text}`, role: 'assistant', content: [{ type: 'text', text }] }
})
const result = { type: 'result', subtype: 'success', is_error: false }
const idle = { type: 'system', subtype: 'session_state_changed', state: 'idle' }

/** Sends `text` and returns what Claude reads once it has it. */
async function hand({ claude, current }: Chat, text: string, delivery?: 'queue-if-active') {
  const before = claude.sent.length
  const send = current.send(text, delivery)
  expect(await send.result).toMatchObject({ ok: true })
  await eventually(() => expect(claude.sent).toHaveLength(before + 1))
  const message = claude.sent[before]!
  // One sent while Claude works waits as a draft, which its handoff submission replaces.
  const id = (await current.submission(send.id)) ? send.id : await current.handoffId(send.id)
  return { id, uuid: String(message.uuid), echo: { ...message, isReplay: true } }
}

const emitAll = ({ claude }: Chat, ...frames: Frame[]) => frames.forEach(claude.emit)

/** The next message goes out once nothing runs, and Claude answers it in its own turn. */
async function expectNextAnswered(chat: Chat) {
  const next = await hand(chat, 'next', 'queue-if-active')
  emitAll(chat, init, next.echo, says('next answer'), result, idle)
  await eventually(async () =>
    expect((await chat.turns()).at(-1)).toMatchObject({ turnId: next.uuid, state: 'completed' })
  )
}

/** A chat whose first turn is over, and a message Claude took but hasn't echoed. */
async function chatWithUnreadMessage(working: boolean) {
  const chat = await keptChat()
  const first = await hand(chat, 'first')
  emitAll(chat, init, first.echo, says('first answer'), ...(working ? [] : [result, idle]))
  await chat.saved()
  return { chat, first, unread: await hand(chat, 'unread') }
}

it.each([{ crash: false }, { crash: true }])(
  'opens no turn for an echo from a Claude that was idle before Orca restarted (crash: $crash)',
  async ({ crash }) => {
    const { chat, first, unread } = await chatWithUnreadMessage(false)
    await chat.restart({ crash })
    emitAll(chat, unread.echo)
    await eventually(async () =>
      expect((await chat.current.submission(unread.id))?.dispatchState).toBe('accepted')
    )
    expect((await chat.turns()).map(({ turnId }) => turnId)).toEqual([first.uuid])
    await expectNextAnswered(chat)
  }
)

it.each([
  { crash: false, closed: false },
  { crash: false, closed: true },
  { crash: true, closed: false }
])(
  'keeps an echo in the turn Claude was running as Orca restarted (crash: $crash, turn ended while closed: $closed)',
  async ({ crash, closed }) => {
    const { chat, first, unread } = await chatWithUnreadMessage(true)
    const rest = () => emitAll(chat, unread.echo, says('unread answer'), result, idle)
    await chat.restart({ crash, ...(closed ? { away: rest } : {}) })
    if (!closed) {
      rest()
    }
    await eventually(async () =>
      expect(await chat.turns()).toMatchObject([{ turnId: first.uuid, state: 'completed' }])
    )
    expect((await chat.current.submission(unread.id))?.answeredInTurn).toMatchObject({
      via: 'steer'
    })
    await expectNextAnswered(chat)
  }
)

it.each([{ closed: false }, { closed: true }])(
  'gives a message its own turn when Orca restarted between its cycle start and its echo (turn ended while closed: $closed)',
  async ({ closed }) => {
    const { chat, first, unread } = await chatWithUnreadMessage(false)
    emitAll(chat, init)
    await chat.saved()
    const rest = () => emitAll(chat, unread.echo, says('unread answer'), result, idle)
    await chat.restart(closed ? { away: rest } : {})
    if (!closed) {
      rest()
    }
    await eventually(async () =>
      expect(await chat.turns()).toMatchObject([
        { turnId: first.uuid, state: 'completed' },
        { turnId: unread.uuid, state: 'completed' }
      ])
    )
    await expectNextAnswered(chat)
  }
)

it('answers a message sent after the restart whose echo comes before its cycle starts', async () => {
  const chat = await keptChat()
  const first = await hand(chat, 'first')
  emitAll(chat, init, first.echo, says('first answer'), result, idle)
  await chat.saved()
  await chat.restart({})
  const sent = await hand(chat, 'after the restart')
  emitAll(chat, sent.echo, init, says('answer'), result, idle)
  await eventually(async () =>
    expect((await chat.turns()).at(-1)).toMatchObject({ turnId: sent.uuid, state: 'completed' })
  )
  await expectNextAnswered(chat)
})
