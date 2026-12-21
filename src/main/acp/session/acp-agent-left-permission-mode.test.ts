import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { CODEBUDDY_LAUNCH_SPEC } from '../../codebuddy/codebuddy-acp-launch-spec'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  type AgentChatPermissionMode
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import {
  AcpScriptedAgent,
  type FakeFrame
} from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}
const SESSION = 'native-session'
const FIRST = 'Keep working.'
const NEXT = 'Also check the print layout.'
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

type Process = { agent: AcpScriptedAgent; mode: string }

/** A saved-as-Ask chat on the real host whose scripted agent is answering its first message. */
async function answeringChat(spec: AcpLaunchSpec = CODEBUDDY_LAUNCH_SPEC) {
  const modes = spec.permissionModeConfig!.values
  const processes: Process[] = []
  /** Each turn started, as `process:mode it runs in:text`. */
  const started: string[] = []
  const open: FakeFrame[] = []
  const answering = { current: false }
  let host: StructuredAgentSessionHost | undefined
  const configOptions = (mode: string) => [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: mode,
      options: Object.values(modes).map((value) => ({ value, name: value }))
    }
  ]
  const startProcess = () => {
    const agent = new AcpScriptedAgent()
    const process: Process = { agent, mode: modes.ask! }
    const number = processes.push(process)
    agent.on('initialize', (frame) =>
      agent.reply(frame, {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } }
      })
    )
    for (const method of ['session/new', 'session/resume']) {
      agent.on(method, (frame) =>
        agent.reply(frame, {
          sessionId: SESSION,
          models: { currentModelId: 'm', availableModels: [{ modelId: 'm', name: 'M' }] },
          configOptions: configOptions(process.mode)
        })
      )
    }
    agent.on('session/set_config_option', (frame) => {
      // Hermes refuses every mode write while it answers.
      if (spec === HERMES_LAUNCH_SPEC && answering.current) {
        agent.fail(frame, -32603, 'Change the mode when the session is idle')
        return
      }
      process.mode = z.object({ value: z.string() }).parse(frame.params).value
      agent.reply(frame, { configOptions: configOptions(process.mode) })
    })
    agent.on('session/prompt', (frame) => {
      const { text } = z
        .object({ prompt: z.tuple([z.object({ text: z.string() })]).rest(z.unknown()) })
        .parse(frame.params).prompt[0]
      started.push(`${number}:${process.mode}:${text}`)
      open.push(frame)
      answering.current = true
    })
    agent.on('session/cancel', () => agent.reply(open.at(-1)!, { stopReason: 'cancelled' }))
    return agent
  }
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const id = input?.identity?.providerHandle?.nativeId
    return {
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: id ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] } : null
    }
  }
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 400,
    optionWriteTimeoutMs: 400,
    connect: (input, options) => new FakeAcpChild(input, options, startProcess()),
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: spec.agent,
      agent: spec.agent,
      providerHandle: undefined,
      accountHome: {
        variable: spec.agent === 'hermes' ? 'HERMES_HOME' : 'CODEBUDDY_CONFIG_DIR',
        path: join(tmpdir(), 'agent-account')
      }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    processes.forEach(({ agent }) => agent.close())
  })
  expect(await rig.send(FIRST).result).toMatchObject({ ok: true })
  await vi.waitFor(() => expect(started).toEqual([`1:${modes.ask}:${FIRST}`]))
  const process = processes[0]!
  const { agent } = process
  return {
    rig,
    adapter,
    agent,
    started,
    /** Whether the agent's first answer was cut off. */
    cancelled: () => agent.frames.some(({ method }) => method === 'session/cancel'),
    finishAnswer: () => {
      answering.current = false
      agent.reply(open[0]!, { stopReason: 'end_turn' })
    },
    /** The agent changes its own mode, as it does after an approval that allows every edit. */
    moveItself: async (mode: string) => {
      process.mode = mode
      agent.notify('session/update', {
        sessionId: SESSION,
        update: { sessionUpdate: 'current_mode_update', currentModeId: mode }
      })
      await vi.waitFor(() =>
        expect(adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe(
          Object.entries(modes).find(([, value]) => value === mode)?.[0]
        )
      )
    },
    pick: async (value: AgentChatPermissionMode) => {
      const option = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value }
      expect(
        await rig.host.setOption(QUEUED_RIG_CALLER, {
          envelope: rig.envelope(option, 'agentSession.setOption', hostTestOperationId()),
          ...option
        })
      ).toMatchObject({ ok: true })
    },
    /** Sends `NEXT` and returns once Orca asks the agent to settle into the chat's mode. */
    sendUntilSettling: async () => {
      const settling = vi.spyOn(adapter, 'settlePermissionTransition')
      const { id, result } = rig.send(NEXT)
      expect(await result).toMatchObject({ ok: true })
      await vi.waitFor(() => expect(settling).toHaveBeenCalled())
      return id
    }
  }
}

type Chat = Awaited<ReturnType<typeof answeringChat>>

/** The agent takes a message for its running turn, then refuses it as that turn ends. */
function missesItsTurn(chat: Chat, meanwhile: () => Promise<void>) {
  chat.agent.on('session/steer', (frame) => {
    void meanwhile().then(() => {
      chat.finishAnswer()
      chat.agent.fail(frame, -32000, 'No running turn')
    })
  })
}

const nextStarted = (chat: Chat) =>
  vi.waitFor(() => expect(chat.started).toHaveLength(2), { timeout: 5_000 })

const firstTurn = async (chat: Chat) => {
  const history = await chat.rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
  return history.ok ? history.page.items.find(({ body }) => body.kind === 'turn')?.body : undefined
}

it.each(['mail', 'person'] as const)(
  'holds a message from %s until the answer ends once the agent leaves its mode',
  async (from) => {
    const chat = await answeringChat()
    await chat.moveItself('acceptEdits')
    if (from === 'mail') {
      const mail = chat.rig.send(NEXT, 'queue-if-active', { internal: true, from: MAIL })
      expect(await mail.result).toMatchObject({ ok: true })
      expect(chat.adapter.steeringMode!(HOST_TEST_SESSION)).toBe('queue')
      expect(await chat.rig.drafts()).toEqual([{ messageId: mail.id, state: 'waiting' }])
    } else {
      await chat.sendUntilSettling()
    }
    chat.finishAnswer()
    await nextStarted(chat)
    expect(chat.started).toEqual([`1:default:${FIRST}`, `2:default:${NEXT}`])
    expect(chat.cancelled()).toBe(false)
    expect(await firstTurn(chat)).toMatchObject({ state: 'completed', outcome: 'success' })
  }
)

it('never starts a missed message in the mode the agent moved to', async () => {
  const chat = await answeringChat()
  missesItsTurn(chat, () => chat.moveItself('acceptEdits'))
  await chat.rig.send(NEXT).result
  await nextStarted(chat)
  expect(chat.started).toEqual([`1:default:${FIRST}`, `2:default:${NEXT}`])
})

it('never starts a missed message in Full access once the person picked Ask', async () => {
  const chat = await answeringChat()
  await chat.pick('full-access')
  await vi.waitFor(() =>
    expect(chat.adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('full-access')
  )
  missesItsTurn(chat, async () => {
    chat.agent.on('session/set_config_option', () => {})
    await chat.pick('ask')
  })
  await chat.rig.send(NEXT).result
  await nextStarted(chat)
  expect(chat.started).toEqual([`1:default:${FIRST}`, `2:default:${NEXT}`])
})

it('still replaces the agent at once for an unanswered pick made during hand-over', async () => {
  const chat = await answeringChat()
  await chat.pick('full-access')
  await chat.moveItself('acceptEdits')
  const { adapter } = chat
  const dispatch = adapter.dispatch.bind(adapter)
  // After Orca's last mode write for this message, before it is admitted.
  vi.spyOn(adapter, 'dispatch').mockImplementationOnce((input) =>
    dispatch({
      ...input,
      beforeDispatch: async () => {
        await input.beforeDispatch?.()
        const asked = new Promise<void>((resolve) =>
          chat.agent.on('session/set_config_option', () => resolve())
        )
        void chat.pick('ask')
        await asked
      }
    })
  )
  await chat.rig.send(NEXT).result
  await nextStarted(chat)
  expect(chat.started).toEqual([`1:default:${FIRST}`, `2:default:${NEXT}`])
  expect(chat.cancelled()).toBe(true)
})

it('refuses a direct message that misses its turn instead of starting it', async () => {
  const chat = await answeringChat()
  // Only an approval this version cannot show lets a person's message skip the queue mid-answer.
  await chat.rig.journal().appendItem(
    { provider: 'orca', clientMessageId: 'newer-approval' },
    {
      kind: 'approval',
      title: 'Newer approval',
      detail: null,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a newer host's subject.
      subject: { kind: 'from-a-newer-version' } as never,
      options: [],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  missesItsTurn(chat, () => chat.moveItself('acceptEdits'))
  const { id, result } = chat.rig.send(NEXT)
  expect(await result).toMatchObject({ ok: true, value: { submission: { clientMessageId: id } } })
  await eventually(async () => {
    expect(await chat.rig.submission(id)).toMatchObject({
      dispatchState: 'rejected',
      rejection: { kind: 'notDelivered' }
    })
  })
  expect(await chat.rig.drafts()).toEqual([])
  expect(chat.started).toEqual([`1:default:${FIRST}`])
})

it('sends a waiting message in the mode picked while it waited', async () => {
  const chat = await answeringChat(HERMES_LAUNCH_SPEC)
  await chat.moveItself('workspace_session')
  await chat.sendUntilSettling()
  await chat.pick('full-access')
  chat.finishAnswer()
  await nextStarted(chat)
  expect(chat.started).toEqual([`1:ask:${FIRST}`, `1:session:${NEXT}`])
  expect(chat.cancelled()).toBe(false)
})

it('keeps mail queued while a message waits, through mode writes the agent leaves unanswered', async () => {
  // An agent that switches its mode in place, so Orca writes the chat's mode while the answer runs.
  const config = {
    ...CODEBUDDY_LAUNCH_SPEC.permissionModeConfig!,
    reopenReportsEnforcedMode: true as const
  }
  const chat = await answeringChat({ ...CODEBUDDY_LAUNCH_SPEC, permissionModeConfig: config })
  await chat.moveItself('acceptEdits')
  const verdicts: (string | undefined)[] = []
  chat.agent.on('session/set_config_option', () => {
    verdicts.push(chat.adapter.steeringMode!(HOST_TEST_SESSION))
  })
  await chat.sendUntilSettling()
  await vi.waitFor(() => expect(verdicts).toEqual(['queue']))
  await chat.pick('full-access')
  verdicts.push(chat.adapter.steeringMode!(HOST_TEST_SESSION))
  expect(verdicts).not.toContain('inject')
})
