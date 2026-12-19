import { describe, expect, it, vi } from 'vitest'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'
import type { JsonlRpcAgentConnectionOptions } from '../../../jsonl-rpc/agent-connection'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { PiRpcSession } from '../rpc-session'
import type { PiRpcConnection } from '../rpc-session-contracts'
import { dispatchPiRpcMessage } from '../rpc-message-dispatch'
import {
  PI_RELOAD_COMMAND_DESCRIPTION,
  PI_RELOAD_COMMAND_NAME,
  PI_RELOAD_STATUS_KEY,
  PI_RELOAD_SUCCESS_TEXT,
  parsePiReloadStatus,
  withPiReloadCommand
} from './rpc-reload-extension'
import { PiRpcReloadCoordinator, PI_RELOAD_STALE_CONTROLS_TEXT } from './rpc-reload-session'

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

type ReloadCommand = { name: string; description: string; source: string }
type ReloadModel = { provider: string; id: string; reasoning: boolean }

type ReloadSessionRig = {
  session: PiRpcSession
  handlers: () => JsonlRpcAgentConnectionOptions
  setCommands: (commands: ReloadCommand[]) => void
  failCommands: (fail: boolean) => void
  setModels: (models: ReloadModel[]) => void
  setStreaming: (streaming: boolean) => void
  reloadedCalls: () => number
  publishCalls: () => number
  transitions: unknown[]
  lifecycleEvents: unknown[]
}

async function openReloadSession(commands: ReloadCommand[]): Promise<ReloadSessionRig> {
  let handlers!: JsonlRpcAgentConnectionOptions
  let commandList = commands
  let commandsFail = false
  let modelList: ReloadModel[] = [{ provider: 'anthropic', id: 'claude-sonnet', reasoning: true }]
  let streaming = false
  const transitions: unknown[] = []
  let publishCalls = 0
  let reloadedCalls = 0
  const lifecycleEvents: unknown[] = []

  const connection: PiRpcConnection = {
    pid: 99_999,
    closed: false,
    rootVerdict: 'live',
    processless: false,
    spawnAbsence: null,
    lastCloseResult: null,
    request: async (command) => {
      if (command === 'get_state') {
        return {
          sessionFile: '/tmp/pi-reload-test.jsonl',
          model: modelList[0],
          thinkingLevel: 'medium',
          isStreaming: streaming,
          isCompacting: false,
          pendingMessageCount: 0
        }
      }
      if (command === 'get_available_models') {
        return { models: modelList }
      }
      if (command === 'get_commands') {
        if (commandsFail) {
          throw new Error('Pi refused get_commands')
        }
        return { commands: commandList }
      }
      if (command === 'get_entries') {
        return { entries: [], leafId: null }
      }
      throw new Error(`Unexpected RPC request: ${command}`)
    },
    send: async () => {},
    close: async () => ({ root: 'exited', tree: 'exited' }),
    pauseReading: () => {},
    resumeReading: () => {},
    onExit: () => {}
  }

  const sink: StructuredAgentSessionEventSink = {
    tryAppendTransition: (transition) => {
      transitions.push(transition)
      return { accepted: true }
    },
    appendItem: () => {},
    appendTombstone: () => {},
    publish: () => {
      publishCalls += 1
    }
  }

  const session = new PiRpcSession(
    {
      identity: {
        sessionId: 'pi-reload-session',
        workspaceId: 'ws-1',
        hostId: 'local',
        agent: 'pi',
        providerHandle: null
      },
      fence: 1,
      spawnToken: 'tok-1',
      events: sink,
      signal: new AbortController().signal
    },
    'gen-1',
    { command: 'pi', cwd: '/tmp', args: ['--mode', 'rpc'] },
    {
      openConnection: (_launch, h) => {
        handlers = h
        return connection
      },
      onLifecycle: (event) => lifecycleEvents.push(event),
      onSettled: () => {},
      persistResumePoint: async () => {},
      logger: recordingStructuredAgentSessionLogger().logger
    },
    {
      command: 'pi',
      cwd: '/tmp',
      fullAccess: true,
      previous: null
    },
    true,
    undefined,
    () => true,
    () => {
      reloadedCalls += 1
    }
  )

  await session.open(new AbortController().signal)
  await settle()
  return {
    session,
    handlers: () => handlers,
    setCommands: (next) => {
      commandList = next
    },
    failCommands: (fail) => {
      commandsFail = fail
    },
    setModels: (next) => {
      modelList = next
    },
    setStreaming: (next) => {
      streaming = next
    },
    reloadedCalls: () => reloadedCalls,
    publishCalls: () => publishCalls,
    transitions,
    lifecycleEvents
  }
}

describe('Pi RPC reload status parsing and catalog augmentation', () => {
  it('parses reloaded and bounded error status frames and ignores unrelated values', () => {
    expect(parsePiReloadStatus('reloaded')).toEqual({ kind: 'reloaded' })
    expect(parsePiReloadStatus('error:Wait for the current response to finish.')).toEqual({
      kind: 'error',
      message: 'Wait for the current response to finish.'
    })
    expect(parsePiReloadStatus('error:   ')).toEqual({
      kind: 'error',
      message: 'Pi reload failed.'
    })
    const longError = parsePiReloadStatus(`error:${'x'.repeat(2048)}`)
    expect(longError).toEqual({ kind: 'error', message: 'x'.repeat(1024) })
    expect(parsePiReloadStatus('ready:abc')).toBeNull()
    expect(parsePiReloadStatus(undefined)).toBeNull()
  })

  it('adds /reload once without duplicating an existing reload command', () => {
    const base = [{ name: 'memory', kind: 'command' as const, description: 'Memory' }]
    expect(withPiReloadCommand(base)).toEqual([
      ...base,
      {
        name: PI_RELOAD_COMMAND_NAME,
        kind: 'command',
        description: PI_RELOAD_COMMAND_DESCRIPTION
      }
    ])
    expect(withPiReloadCommand(base, false)).toBe(base)
    const existing = [{ name: 'reload', kind: 'command' as const, description: 'Custom reload' }]
    expect(withPiReloadCommand(existing)).toBe(existing)
  })
})

describe('PiRpcSession reload lifecycle', () => {
  it('refreshes commands and options after /reload settles and shows errors without ending a live turn', async () => {
    const rig = await openReloadSession([
      { name: 'reload', description: PI_RELOAD_COMMAND_DESCRIPTION, source: 'extension' }
    ])
    const { session, transitions, lifecycleEvents } = rig
    expect(session.startup.commands?.map((c) => c.name)).toEqual(['reload'])
    const initialPublishes = rig.publishCalls()

    // Simulate new command and model appearing on disk before /reload runs.
    rig.setCommands([
      {
        name: PI_RELOAD_COMMAND_NAME,
        description: PI_RELOAD_COMMAND_DESCRIPTION,
        source: 'extension'
      },
      { name: 'fresh-prompt', description: 'Added on disk', source: 'prompt' }
    ])
    rig.setModels([
      { provider: 'anthropic', id: 'claude-sonnet', reasoning: true },
      { provider: 'anthropic', id: 'claude-opus', reasoning: true }
    ])

    void session.submit('msg-reload', 1_000, { type: 'prompt', message: '/reload', images: [] })
    await Promise.resolve()
    rig.handlers().onRecord?.({
      type: 'extension_ui_request',
      id: 'st-1',
      method: 'setStatus',
      statusKey: PI_RELOAD_STATUS_KEY,
      statusText: 'reloaded'
    } satisfies JsonlRpcRecord)
    // Refresh waits for the prompt reply so Pi finishes post-session_start resource discovery first.
    expect(rig.reloadedCalls()).toBe(0)

    rig.handlers().onRecord?.({
      type: 'response',
      command: 'prompt',
      success: true,
      data: { disposition: 'handled' }
    })
    await settle()

    expect(rig.reloadedCalls()).toBe(1)
    expect(session.startup.commands?.map((c) => c.name)).toEqual(['reload', 'fresh-prompt'])
    expect(rig.publishCalls()).toBeGreaterThan(initialPublishes)
    expect(JSON.stringify(transitions)).toContain(PI_RELOAD_SUCCESS_TEXT)
    expect(
      lifecycleEvents.some(
        (event) =>
          typeof event === 'object' &&
          event !== null &&
          'type' in event &&
          event.type === 'options-reported' &&
          'catalogListing' in event &&
          JSON.stringify(event.catalogListing).includes('claude-opus')
      )
    ).toBe(true)

    // While streaming, a /reload error emits a warning status without ending the running turn.
    rig.setStreaming(true)
    rig.handlers().onRecord?.({ type: 'agent_start' })
    void session.submit('msg-reload-busy', 2_000, {
      type: 'prompt',
      message: '/reload',
      images: []
    })
    await Promise.resolve()
    rig.handlers().onRecord?.({
      type: 'extension_ui_request',
      id: 'st-2',
      method: 'setStatus',
      statusKey: PI_RELOAD_STATUS_KEY,
      statusText: 'error:Wait for the current response to finish before reloading.'
    })
    rig.handlers().onRecord?.({
      type: 'response',
      command: 'prompt',
      success: true,
      data: { disposition: 'handled' }
    })
    await settle()

    expect(session.turns.working).toBe(true)
    expect(JSON.stringify(transitions)).toContain(
      'Wait for the current response to finish before reloading.'
    )
  })

  it('refuses /reload when the chat has no reload command to run it', async () => {
    const rig = await openReloadSession([
      { name: 'compact', description: 'Compact the chat', source: 'extension' }
    ])
    const outcome = await dispatchPiRpcMessage(
      rig.session,
      {
        sessionId: 'pi-reload-session',
        fence: 1,
        clientMessageId: 'msg-no-reload',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/reload' }] }
      },
      recordingStructuredAgentSessionLogger().logger,
      () => true
    )
    expect(outcome.state).toBe('rejected')
    expect(outcome.state === 'rejected' && outcome.rejection.kind).toBe('commandUnavailable')
    // A command list that never reached the chat is not a reason to forward /reload to the model.
    rig.session.startup.commands = undefined
    const unknown = await dispatchPiRpcMessage(
      rig.session,
      {
        sessionId: 'pi-reload-session',
        fence: 1,
        clientMessageId: 'msg-unknown-reload',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/reload' }] }
      },
      recordingStructuredAgentSessionLogger().logger,
      () => true
    )
    expect(unknown.state).toBe('rejected')
    expect(unknown.state === 'rejected' && unknown.rejection.kind).toBe('commandUnavailable')
  })

  it('tells the user when the post-reload controls could not be refreshed', async () => {
    const rig = await openReloadSession([
      {
        name: PI_RELOAD_COMMAND_NAME,
        description: PI_RELOAD_COMMAND_DESCRIPTION,
        source: 'extension'
      }
    ])
    rig.failCommands(true)
    rig.handlers().onRecord?.({
      type: 'extension_ui_request',
      id: 'st-fail',
      method: 'setStatus',
      statusKey: PI_RELOAD_STATUS_KEY,
      statusText: 'reloaded'
    } satisfies JsonlRpcRecord)
    await settle()
    expect(JSON.stringify(rig.transitions)).toContain(PI_RELOAD_STALE_CONTROLS_TEXT)
  })

  it('runs the pending reload refresh when a refused prompt releases dispatch', async () => {
    const rig = await openReloadSession([
      {
        name: PI_RELOAD_COMMAND_NAME,
        description: PI_RELOAD_COMMAND_DESCRIPTION,
        source: 'extension'
      }
    ])
    void rig.session.submit('msg-reload-refused', 1_000, {
      type: 'prompt',
      message: '/reload',
      images: []
    })
    await Promise.resolve()
    rig.handlers().onRecord?.({
      type: 'extension_ui_request',
      id: 'st-refused',
      method: 'setStatus',
      statusKey: PI_RELOAD_STATUS_KEY,
      statusText: 'reloaded'
    } satisfies JsonlRpcRecord)
    rig.setCommands([
      {
        name: PI_RELOAD_COMMAND_NAME,
        description: PI_RELOAD_COMMAND_DESCRIPTION,
        source: 'extension'
      },
      { name: 'fresh-prompt', description: 'Added on disk', source: 'prompt' }
    ])
    expect(rig.session.startup.commands?.map((c) => c.name)).toEqual(['reload'])
    rig.handlers().onRecord?.({
      type: 'response',
      command: 'prompt',
      success: false,
      error: 'Pi rejected the prompt'
    })
    await vi.waitFor(() =>
      expect(rig.session.startup.commands?.map((c) => c.name)).toEqual(['reload', 'fresh-prompt'])
    )
  })

  it('runs the pending reload refresh when an unwritable retry settles', async () => {
    const rig = await openReloadSession([
      {
        name: PI_RELOAD_COMMAND_NAME,
        description: PI_RELOAD_COMMAND_DESCRIPTION,
        source: 'extension'
      }
    ])
    let writable = true
    const before = Object.assign(async () => {}, { canWrite: () => writable })
    void rig.session.submit(
      'msg-reload-retry',
      1_000,
      { type: 'prompt', message: '/reload', images: [] },
      before
    )
    await Promise.resolve()
    vi.useFakeTimers()
    try {
      // A sign-in refusal waits out its retry timer, so nothing is waiting to hold the status row.
      rig.handlers().onRecord?.({
        type: 'response',
        command: 'prompt',
        success: false,
        error: 'No API key found for the selected model.'
      })
      rig.handlers().onRecord?.({
        type: 'extension_ui_request',
        id: 'st-retry',
        method: 'setStatus',
        statusKey: PI_RELOAD_STATUS_KEY,
        statusText: 'reloaded'
      } satisfies JsonlRpcRecord)
      rig.setCommands([
        {
          name: PI_RELOAD_COMMAND_NAME,
          description: PI_RELOAD_COMMAND_DESCRIPTION,
          source: 'extension'
        },
        { name: 'fresh-prompt', description: 'Added on disk', source: 'prompt' }
      ])
      writable = false
      await vi.advanceTimersByTimeAsync(250)
    } finally {
      vi.useRealTimers()
    }
    await vi.waitFor(() =>
      expect(rig.session.startup.commands?.map((c) => c.name)).toEqual(['reload', 'fresh-prompt'])
    )
  })

  it('keeps a reload status from a chat still attaching and reports it once open', () => {
    let live = false
    let notices = 0
    const coordinator = new PiRpcReloadCoordinator({
      generation: 'gen-1',
      sessionId: 'pi-reload-opening',
      isOpenAndLive: () => live,
      isOpening: () => !live,
      hasInFlightTurn: () => false,
      emitStatus: () => {
        notices += 1
      },
      refreshAfterReload: async () => true,
      logger: recordingStructuredAgentSessionLogger().logger
    })
    coordinator.receive({ kind: 'error', message: 'reload failed while attaching' })
    expect(notices).toBe(0)
    live = true
    coordinator.opened()
    expect(notices).toBe(1)
  })

  it('keeps a pending post-reload refresh until no turn holds dispatch', () => {
    let inFlight = true
    let refreshes = 0
    let warnings = 0
    const coordinator = new PiRpcReloadCoordinator({
      generation: 'gen-1',
      sessionId: 'pi-reload-coordinator',
      isOpenAndLive: () => true,
      isOpening: () => false,
      hasInFlightTurn: () => inFlight,
      emitStatus: (event) => {
        if (JSON.stringify(event).includes(PI_RELOAD_STALE_CONTROLS_TEXT)) {
          warnings += 1
        }
      },
      refreshAfterReload: async () => {
        refreshes += 1
        return false
      },
      logger: recordingStructuredAgentSessionLogger().logger
    })
    coordinator.receive({ kind: 'reloaded' })
    // An earlier turn settling must not spend the refresh the /reload prompt still owes.
    coordinator.flushPending()
    expect(refreshes).toBe(0)
    inFlight = false
    coordinator.flushPending()
    expect(refreshes).toBe(1)
    expect(warnings).toBe(0)
  })
})
