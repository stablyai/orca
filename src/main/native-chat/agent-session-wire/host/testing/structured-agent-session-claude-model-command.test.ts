import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it } from 'vitest'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../../../claude/claude-stream-json-connection'
import { ClaudeControlRequestError } from '../../../../claude/sdk-transport/claude-agent-sdk-control-requests'
import { ClaudeStructuredSessionAdapter } from '../../../../claude/structured/claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../../../../claude/structured/launch/claude-structured-launch-resolution'
import { structuredClaudeLifecycleEvent } from '../../../../runtime/agent-session/installation/structured-claude-runtime-adapter'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'

// Real host, real Claude adapter, scripted CLI. Frames follow Claude Code 2.1.352: a failed `/model`
// ends like one that worked, and only the settings tell them apart.

const RESOLVED: Record<string, string> = {
  default: 'claude-opus-5-5',
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5'
}
const resolved = (model: string) => RESOLVED[model.toLowerCase()] ?? model

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

function scriptedCli(startModel: string, handlers: ClaudeStreamJsonConnectionHandlers) {
  const cli: {
    model: string
    turns: string[]
    holdsSettings: boolean | 'all'
    /** Claude goes idle before it echoes a `/model`, and sends no result for it. */
    echoesLate: boolean
    refusesEffort: boolean
    /** Settings reads after a turn's result fail. */
    failsSettings: boolean
    results: number
    reads: number
  } = {
    model: resolved(startModel),
    turns: [],
    holdsSettings: false,
    echoesLate: false,
    refusesEffort: false,
    failsSettings: false,
    results: 0,
    reads: 0
  }
  const waiting: (() => void)[] = []
  let ended = false
  let asked = 0
  const emit = (frame: Record<string, unknown>) =>
    handlers.onMessage?.({ session_id: THREAD, parent_tool_use_id: null, ...frame })
  const run = (message: Record<string, unknown>) => {
    const uuid = String(message.uuid)
    const text = JSON.stringify(message.message)
    const lifecycle = (state: string) =>
      emit({ type: 'command_lifecycle', command_uuid: uuid, state, uuid: `${uuid}-${state}` })
    lifecycle('started')
    emit({ type: 'system', subtype: 'init', model: cli.model, uuid: `${uuid}-init` })
    const model = /"\/model ([^"]+)"/.exec(text)?.[1]
    if (model === undefined) {
      cli.turns.push(cli.model)
    } else if (model === 'refused-model') {
      emit({
        type: 'system',
        subtype: 'model_refusal_fallback',
        original_model: cli.model,
        fallback_model: 'claude-opus-5-5',
        uuid: `${uuid}-fallback`
      })
      cli.model = 'claude-opus-5-5'
    } else if (model !== 'missing-model') {
      cli.model = resolved(model)
    }
    if (model !== undefined && cli.echoesLate) {
      lifecycle('completed')
      emit({
        type: 'system',
        subtype: 'session_state_changed',
        state: 'idle',
        uuid: `${uuid}-idle`
      })
      emit({ ...message, isReplay: true })
      return
    }
    emit({ ...message, isReplay: true })
    cli.results += 1
    emit({ type: 'result', subtype: 'success', is_error: false, uuid: `${uuid}-result` })
    lifecycle('completed')
    emit({ type: 'system', subtype: 'session_state_changed', state: 'idle', uuid: `${uuid}-idle` })
  }
  const connection: ClaudeStreamJsonConnection = {
    pid: 4242,
    spawned: Promise.resolve(),
    get closed() {
      return ended
    },
    exitVerdict: { root: 'live', tree: 'live' },
    send: async (message, beforeDispatch) => {
      await beforeDispatch?.()
      void setImmediate().then(() => run(message))
    },
    close: async () => {
      if (!ended) {
        ended = true
        Object.assign(connection.exitVerdict, { root: 'exited', tree: 'exited' })
        handlers.onExit?.(new Error('closed'), { expected: true })
      }
      return true
    },
    interrupt: async () => undefined,
    cancelAsyncMessage: async () => false,
    setModel: async (model) => {
      cli.model = resolved(model ?? 'default')
    },
    setPermissionMode: async () => {},
    applyFlagSettings: async () => {
      if (cli.refusesEffort) {
        throw new ClaudeControlRequestError('apply_flag_settings', 'refused')
      }
    },
    stopTask: async () => {},
    backgroundTask: async () => false,
    supportedModels: async () => [],
    mcpServerStatus: async () => [],
    initializationResult: async () => ({
      commands: [],
      output_style: 'default',
      available_output_styles: ['default'],
      models: Object.entries(RESOLVED).map(([value, resolvedModel]) => ({
        value,
        resolvedModel,
        displayName: value,
        description: ''
      })),
      account: { tokenSource: 'x' }
    }),
    getSettings: async () => {
      if (cli.failsSettings && cli.results > 0) {
        throw new Error('timed out')
      }
      asked += 1
      const answer = { applied: { model: cli.model, effort: null } }
      if (
        cli.holdsSettings === 'all' ||
        (cli.holdsSettings && cli.model !== resolved(startModel))
      ) {
        await new Promise<void>((resolve) => waiting.push(resolve))
      }
      cli.reads += 1
      return answer
    },
    getContextUsage: async () => {
      throw new Error('not scripted')
    },
    renameSession: async () => {}
  }
  const answerSettings = () => {
    cli.holdsSettings = false
    waiting.splice(0).forEach((resolve) => resolve())
  }
  return Object.assign(cli, {
    connection,
    startModel,
    waiting,
    answerSettings,
    pendingReads: () => asked - cli.reads - waiting.length
  })
}

/** A Claude chat saved on Sonnet. */
async function sonnetChat() {
  const starts: ReturnType<typeof scriptedCli>[] = []
  const adapter = new ClaudeStructuredSessionAdapter({
    resolveLaunch: async () => ({
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: THREAD },
      cwd: '/private-fixture/workspace',
      claudeConfigDir: '/private-fixture/claude',
      providerSessionId: THREAD,
      resumeLeafUuid: null,
      resumesTranscript: false,
      cliFlag: async () => 'supported',
      continuesChain: starts.length > 0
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
    openConnection: async (launch, handlers) => {
      const started = scriptedCli(launch.options?.model ?? 'default', handlers ?? {})
      starts.push(started)
      return started.connection
    }
  })
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    hostDeps: { adapter },
    attach: { options: { model: 'sonnet' } }
  })
  const current = rig
  const child = () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child
  const ready = () => eventually(() => expect(child()?.phase).toBe('ready'))
  await ready()
  /** Every settings read is answered, unless held, and what it reported is saved. */
  const settled = async () => {
    const cli = starts.at(-1)!
    await eventually(() => expect(cli.pendingReads()).toBe(0))
    await setImmediate()
    await current.host.serialize(SESSION, async () => {})
  }
  const send = async (text: string, options?: RigSendOptions) => {
    const answered = new Map(starts.map((cli) => [cli, cli.results]))
    const before = () => answered.get(starts.at(-1)!) ?? 0
    const sent = current.send(text, undefined, options)
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(async () =>
      expect((await current.submission(sent.id))?.dispatchState).toBe('accepted')
    )
    await eventually(() => expect(starts.at(-1)!.results).toBeGreaterThan(before()))
    await settled()
  }
  return {
    starts,
    send,
    settled,
    saved: () => current.store.getRecord(SESSION)?.options?.model,
    pick: async (value: string) => {
      const fields = { key: 'model', value }
      expect(
        await current.host.mutations.setOption(QUEUED_RIG_CALLER, {
          envelope: current.envelope(fields, 'agentSession.setOption', hostTestOperationId()),
          ...fields
        })
      ).toMatchObject({ ok: true })
    },
    /** Puts the chat to sleep, sends the next message and returns the Claude that answers it. */
    reopen: async () => {
      const { lifetime } = current.host.collaboratorsForTests()
      await current.host.serialize(SESSION, () =>
        lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
      )
      await eventually(() => expect(child()).toBeFalsy())
      await send('more work')
      return starts.at(-1)!
    }
  }
}

it.each([
  { asked: 'Opus', saved: 'opus', runs: 'claude-opus-5-5' },
  { asked: 'claude-opus-5-6', saved: 'claude-opus-5-6', runs: 'claude-opus-5-6' },
  { asked: 'default', saved: 'claude-opus-5-5', runs: 'claude-opus-5-5' }
])('reopens on the model a person chose with /model $asked', async ({ asked, saved, runs }) => {
  const chat = await sonnetChat()
  await chat.send(`/model ${asked}`)
  await chat.send('work')
  expect(chat.starts[0]!.turns).toEqual([runs])

  const reopened = await chat.reopen()
  expect(chat.starts).toHaveLength(2)
  expect(reopened).toMatchObject({ startModel: saved, turns: [runs] })
  expect(chat.saved()).toBe(saved)
})

const AGENT_MAIL: RigSendOptions = {
  internal: true,
  from: { kind: 'agent', senders: [], orchestration: null }
}
const UNSAVED: { name: string; asked: string; options?: RigSendOptions }[] = [
  { name: 'a failed command', asked: 'missing-model' },
  { name: 'a failed command during a refusal fallback', asked: 'refused-model' },
  {
    name: 'agent mail',
    asked: 'opus',
    options: AGENT_MAIL
  },
  {
    name: 'a chat app',
    asked: 'opus',
    options: { internal: true, personsMessage: true, origin: 'connector' }
  }
]
it.each(UNSAVED)('keeps the saved model after $name', async ({ asked, options }) => {
  const chat = await sonnetChat()
  await chat.send(`/model ${asked}`, options)
  expect(await chat.reopen()).toMatchObject({ startModel: 'sonnet', turns: ['claude-sonnet-5-5'] })
})

it.each([
  { name: 'agent mail', asked: 'opus', options: AGENT_MAIL },
  { name: 'a refusal fallback', asked: 'refused-model', options: undefined }
])('saves a short name for the model $name already switched to', async ({ asked, options }) => {
  const chat = await sonnetChat()
  await chat.send(`/model ${asked}`, options)
  expect(chat.starts[0]!.model).toBe('claude-opus-5-5')
  expect(chat.saved()).toBe('sonnet')
  await chat.send('/model opus')
  expect(await chat.reopen()).toMatchObject({ startModel: 'opus', turns: ['claude-opus-5-5'] })
})

it('keeps a pick made before the command is saved, and runs it', async () => {
  const chat = await sonnetChat()
  const cli = chat.starts[0]!
  cli.holdsSettings = true
  await chat.send('/model opus')
  await eventually(() => expect(cli.waiting.length).toBeGreaterThan(0))
  await chat.pick('sonnet')
  cli.answerSettings()
  await chat.settled()
  await chat.send('work')
  expect(cli.turns).toEqual(['claude-sonnet-5-5'])
  expect(await chat.reopen()).toMatchObject({ startModel: 'sonnet' })
})

it('saves the command when the next message goes out first', async () => {
  const chat = await sonnetChat()
  const cli = chat.starts[0]!
  cli.holdsSettings = true
  await chat.send('/model opus')
  await chat.send('work')
  cli.answerSettings()
  await chat.settled()
  expect(cli.turns).toEqual(['claude-opus-5-5'])
  expect(await chat.reopen()).toMatchObject({ startModel: 'opus' })
})

it('keeps a model chosen by a command when the next command fails before it is saved', async () => {
  const chat = await sonnetChat()
  const cli = chat.starts[0]!
  cli.holdsSettings = true
  await chat.send('/model opus')
  await eventually(() => expect(cli.waiting).toHaveLength(1))
  cli.holdsSettings = false
  await chat.send('/model missing-model')
  cli.answerSettings()
  await chat.settled()
  expect(await chat.reopen()).toMatchObject({ startModel: 'opus', turns: ['claude-opus-5-5'] })
})

it('keeps a model chosen by a command when the next command is never written', async () => {
  const chat = await sonnetChat()
  const cli = chat.starts[0]!
  cli.holdsSettings = true
  await chat.send('/model opus')
  await eventually(() => expect(cli.waiting).toHaveLength(1))
  cli.holdsSettings = false
  cli.refusesEffort = true
  const refused = rig!.send('/model haiku', undefined, {
    carried: { model: 'sonnet', effort: 'high' }
  })
  await refused.result
  await eventually(async () =>
    expect((await rig!.submission(refused.id))?.dispatchState).toBe('rejected')
  )
  cli.refusesEffort = false
  cli.answerSettings()
  await chat.settled()
  await chat.send('work')
  expect(chat.starts).toHaveLength(1)
  expect(cli.turns).toEqual(['claude-opus-5-5'])
  expect(await chat.reopen()).toMatchObject({ startModel: 'opus', turns: ['claude-opus-5-5'] })
})

it('runs a pick made while a command is being prepared', async () => {
  const chat = await sonnetChat()
  const cli = chat.starts[0]!
  cli.holdsSettings = 'all'
  const command = chat.send('/model opus')
  await eventually(() => expect(cli.waiting).toHaveLength(1))
  await chat.pick('sonnet')
  cli.answerSettings()
  await command
  await chat.send('work')
  expect(cli.turns).toEqual(['claude-sonnet-5-5'])
  expect(await chat.reopen()).toMatchObject({ startModel: 'sonnet' })
})

it('saves a command that Claude echoes only after going idle', async () => {
  const chat = await sonnetChat()
  const cli = chat.starts[0]!
  cli.echoesLate = true
  const command = rig!.send('/model opus')
  await command.result
  await eventually(async () =>
    expect((await rig!.submission(command.id))?.dispatchState).toBe('accepted')
  )
  await chat.send('work')
  expect(cli.turns).toEqual(['claude-opus-5-5'])
  expect(await chat.reopen()).toMatchObject({ startModel: 'opus' })
})

it('never saves a failed command for the model that agent mail switched to', async () => {
  const chat = await sonnetChat()
  const cli = chat.starts[0]!
  cli.failsSettings = true
  await chat.send('/model missing-model')
  cli.failsSettings = false
  await chat.send('/model opus', AGENT_MAIL)
  expect(cli.model).toBe('claude-opus-5-5')
  expect(await chat.reopen()).toMatchObject({ startModel: 'sonnet' })
})
