import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID } from '#shared/agent-session/options/selection/agent-default-model-consent'
import { GAJAE_CODE_ACP_DIALECT } from '../../../gajae-code/gajae-code-acp-dialect'
import { GAJAE_CODE_LAUNCH_SPEC } from '../../../gajae-code/gajae-code-acp-launch-spec'
import type { AcpSessionHost } from '../../acp-dialects/acp-hosted-session-dialect'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestMessage,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentRegistry } from '../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import {
  createAcpAgentConnection,
  type AcpAgentConnection
} from '../../process/acp-agent-connection'
import { acpStructuredAgentDefinition } from '../acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../acp-structured-session-adapter'
import { AGENT } from './acp-hosted-agent.test-fixture'

export type SessionHostHooks = {
  end: (host: AcpSessionHost | undefined) => Promise<void>
  read?: () => Promise<AcpSessionHost | undefined>
}

/** A chat on a real agent process whose session `end` ends once that process is gone. */
export async function openHostedChat(
  disposals: (() => Promise<unknown>)[],
  sessionHost: SessionHostHooks,
  chat: { goal?: 'goal' | 'refuses-first-pause'; onMessageAdmitted?: () => void } = {}
) {
  const folder = await mkdtemp(join(tmpdir(), 'orca-acp-hosted-exit-'))
  const log = join(folder, 'prompts')
  const unreadable = join(folder, 'unreadable')
  const initialized = join(folder, 'initialized')
  writeFileSync(log, '')
  writeFileSync(initialized, '')
  const spec = {
    ...GAJAE_CODE_LAUNCH_SPEC,
    instructions: undefined,
    startSharedProcess: undefined,
    sharedToolProcess: undefined,
    endSessionHost: (_launch: unknown, _session: string, host: AcpSessionHost | undefined) =>
      sessionHost.end(host),
    dialect: {
      clientCapabilities: GAJAE_CODE_ACP_DIALECT.clientCapabilities,
      modelValues: GAJAE_CODE_ACP_DIALECT.modelValues,
      askCapabilities: GAJAE_CODE_ACP_DIALECT.askCapabilities,
      pauseOwnWork: GAJAE_CODE_ACP_DIALECT.pauseOwnWork,
      askFromNow: GAJAE_CODE_ACP_DIALECT.askFromNow,
      reactiveWakeups: GAJAE_CODE_ACP_DIALECT.reactiveWakeups,
      agentPhase: GAJAE_CODE_ACP_DIALECT.agentPhase,
      silentTurnRunning: GAJAE_CODE_ACP_DIALECT.silentTurnRunning,
      notification: GAJAE_CODE_ACP_DIALECT.notification,
      promptBusy: GAJAE_CODE_ACP_DIALECT.promptBusy,
      promptTaken: GAJAE_CODE_ACP_DIALECT.promptTaken,
      makeRoomForPrompt: GAJAE_CODE_ACP_DIALECT.makeRoomForPrompt,
      closesSession: true as const,
      sessionAttached: async (request: (method: string, params: unknown) => Promise<unknown>) => {
        await request('_test/attached', {})
        return true
      },
      sessionHost: async () => sessionHost.read?.() ?? { generation: 1 }
    }
  }
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const id = input?.identity?.providerHandle?.nativeId
    return {
      spec,
      command: process.execPath,
      prefixArgs: [],
      args: ['-e', AGENT, '--', log, unreadable, initialized, chat.goal ?? 'no-goal'],
      cwd: folder,
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: id ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] } : null
    }
  }
  const connections: AcpAgentConnection[] = []
  let host: StructuredAgentSessionHost | undefined
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: folder,
    readProcessStartTime: async () => 1,
    connect: (input, options) => {
      const connection = createAcpAgentConnection(input, options)
      connections.push(connection)
      return connection
    },
    onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    restartable: true,
    attach: {
      provider: 'gajae-code',
      agent: 'gajae-code',
      providerHandle: undefined,
      accountHome: { variable: 'GJC_CODING_AGENT_DIR', path: folder }
    },
    hostDeps: { agents, adapter: router, onMessageAdmitted: chat.onMessageAdmitted }
  })
  host = rig.host
  disposals.push(
    () => rm(folder, { recursive: true, force: true }),
    () => rig.dispose(),
    () => router.closeAll()
  )
  const send = async (text: string, options?: { model: string }) => {
    const body = hostTestMessage(text)
    const id = hostTestOperationId()
    const fields = { body: agentSessionMessagePayload(body), ...(options ? { options } : {}) }
    const envelope = rig.envelope(fields, 'agentSession.send', id)
    const { runtimeFence } = rig.store.getRecord(HOST_TEST_SESSION)!.lease
    const sent = await rig.host.send(QUEUED_RIG_CALLER, {
      envelope: { ...envelope, expectedRuntimeFence: runtimeFence },
      ...fields,
      body,
      userSend: true
    })
    expect(sent).toMatchObject({ ok: true })
    return id
  }
  const items = async () => {
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    if (!history.ok) {
      throw new Error('history refused')
    }
    return history.page.items.map(({ body }) => body)
  }
  const lines = (path: string) => () => readFileSync(path, 'utf8').split('\n').filter(Boolean)
  return {
    send,
    sendNow: (messageId: string) => rig.sendNow(messageId),
    restartHost: async () => {
      await rig.restartHostProcess()
      host = rig.host
    },
    items,
    queued: rig.drafts,
    journal: rig.journal,
    drainQueue: (messageId: string) => {
      rig.host.queued.drain.schedule(HOST_TEST_SESSION)
      return rig.host.serialize(HOST_TEST_SESSION, () =>
        rig.journal().queuedMessages.get(messageId)
      )
    },
    caughtUp: () => connections.at(-1)!.requestExtension('_test/ping', {}),
    childGeneration: () =>
      rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.child?.generation,
    submission: rig.submission,
    /** The send a queued message was last handed over as. */
    handoff: rig.handoff,
    delivered: lines(log),
    /** Who asks for permission, per agent process started. */
    askedBy: lines(initialized),
    /** The permission mode the running agent is reported in; null when Orca reports none. */
    reportedMode: async () =>
      (await rig.host.mutations.readOptions(HOST_TEST_SESSION)).current.reportedPermissionMode,
    stop: async () => {
      const envelope = rig.envelope({}, 'agentSession.cancel', hostTestOperationId())
      const { runtimeFence } = rig.store.getRecord(HOST_TEST_SESSION)!.lease
      return rig.host.mutations.cancel(QUEUED_RIG_CALLER, {
        envelope: { ...envelope, expectedRuntimeFence: runtimeFence }
      })
    },
    stopNamed: async (turnId: string, surface?: { sparesListedTasks?: boolean }) => {
      const fields = { turnId }
      const envelope = rig.envelope(fields, 'agentSession.cancel', hostTestOperationId())
      const { runtimeFence } = rig.store.getRecord(HOST_TEST_SESSION)!.lease
      return rig.host.mutations.cancel(
        QUEUED_RIG_CALLER,
        {
          envelope: { ...envelope, expectedRuntimeFence: runtimeFence },
          ...fields
        },
        surface
      )
    },
    /** Exposes the live ACP lane for narrow backpressure verification. */
    liveLane: () => {
      const s = adapter['children'].sessions.get(HOST_TEST_SESSION)
      return s && 'lane' in s ? s.lane : null
    },
    rejectConcreteModel: async (model: string) => {
      writeFileSync(`${log}.refuse-model`, '')
      writeFileSync(`${log}.model-writes`, '')
      const pick = (key: string) => {
        const fields = { key, value: model }
        return rig.host.mutations.setOption(QUEUED_RIG_CALLER, {
          envelope: rig.envelope(fields, 'agentSession.setOption', hostTestOperationId()),
          ...fields
        })
      }
      expect(await pick(AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID)).toMatchObject({ ok: true })
      return pick('model')
    },
    modelWrites: lines(`${log}.model-writes`),
    readModel: async () => (await rig.host.mutations.readOptions(HOST_TEST_SESSION)).current.model,
    pickPermission: async (value: AgentChatPermissionChoice) => {
      const fields = { key: 'permissionMode', value }
      const envelope = rig.envelope(fields, 'agentSession.setOption', hostTestOperationId())
      const { runtimeFence } = rig.store.getRecord(HOST_TEST_SESSION)!.lease
      const picked = await rig.host.mutations.setOption(QUEUED_RIG_CALLER, {
        envelope: { ...envelope, expectedRuntimeFence: runtimeFence },
        ...fields
      })
      expect(picked).toMatchObject({ ok: true })
    },
    turns: async () =>
      (await items()).flatMap((body) =>
        body.kind === 'turn' && 'state' in body ? [body.state] : []
      ),
    failures: async () =>
      (await items()).flatMap((body) =>
        body.kind === 'status' && 'failure' in body ? [body.failure?.kind] : []
      ),
    waitsForEnd: () =>
      Boolean(rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.child?.close),
    /** Ends the agent process, so the next message starts one. */
    evict: () => rig.host.close(HOST_TEST_SESSION, 'evict'),
    note: (line: string) => appendFileSync(log, `${line}\n`),
    closeSession: () => connections.at(-1)!.closeSession('hosted'),
    kill: () => process.kill(connections.at(-1)!.pid!, 'SIGKILL'),
    /** A Stop as the adapter gets it. */
    cancelTurn: (
      input: {
        turnId?: string
        prompt?: { itemId: string }
        resolveLiveTurnId?: () => Promise<string | null>
      } = {}
    ) =>
      adapter.cancelTurn({
        sessionId: HOST_TEST_SESSION,
        fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
        ...input
      }),
    /** Closes the protocol under a live process, as a broken pipe does. */
    lose: () => connections.at(-1)!['peer'].close(new Error('pipe broke')),
    stopStreaming: () => rmSync(`${log}.streaming`),
    /** The turn the agent runs by itself ends, and its next one is already streaming. */
    endOwnTurn: () => writeFileSync(`${log}.boundary`, ''),
    /** Sends as the composer does while a turn runs: held until the turn ends. */
    queue: async (text: string) => {
      const body = hostTestMessage(text)
      const fields = {
        body: agentSessionMessagePayload(body),
        delivery: 'queue-if-active' as const
      }
      const envelope = rig.envelope(fields, 'agentSession.send', hostTestOperationId())
      const { runtimeFence } = rig.store.getRecord(HOST_TEST_SESSION)!.lease
      const sent = await rig.host.send(QUEUED_RIG_CALLER, {
        envelope: { ...envelope, expectedRuntimeFence: runtimeFence },
        ...fields,
        body,
        userSend: true
      })
      expect(sent).toMatchObject({ ok: true, value: { queued: expect.anything() } })
      return envelope.clientOperationId
    },
    set: (
      flag: 'slowopen' | 'refuseclose' | 'refuseresume' | 'holdpause' | 'holdhost' | 'streaming'
    ) => writeFileSync(`${log}.${flag}`, ''),
    unset: (flag: 'slowopen' | 'refuseclose' | 'holdpause' | 'holdhost' | 'streaming') =>
      rmSync(`${log}.${flag}`, { force: true }),
    forceClose: () => adapter.forceCloseSession(HOST_TEST_SESSION),
    breakReads: () => writeFileSync(unreadable, ''),
    fixReads: () => rmSync(unreadable)
  }
}
