import { describe, expect, it } from 'vitest'
import type { JsonlRpcRecord } from '../../../jsonl-rpc/peer'
import type { JsonlRpcAgentConnectionOptions } from '../../../jsonl-rpc/agent-connection'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { PiRpcSession } from '../rpc-session'
import type { PiRpcConnection } from '../rpc-session-contracts'
import {
  PI_RELOAD_COMMAND_DESCRIPTION,
  PI_RELOAD_COMMAND_NAME,
  PI_RELOAD_STATUS_KEY,
  PI_RELOAD_SUCCESS_TEXT,
  parsePiReloadStatus,
  withPiReloadCommand
} from './rpc-reload-extension'

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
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
    const existing = [{ name: 'reload', kind: 'command' as const, description: 'Custom reload' }]
    expect(withPiReloadCommand(existing)).toBe(existing)
  })
})

describe('PiRpcSession reload lifecycle', () => {
  it('refreshes commands and options after /reload settles and shows errors without ending a live turn', async () => {
    let handlers!: JsonlRpcAgentConnectionOptions
    let commandList = [
      { name: 'reload', description: PI_RELOAD_COMMAND_DESCRIPTION, source: 'extension' }
    ]
    let modelList = [{ provider: 'anthropic', id: 'claude-sonnet', reasoning: true }]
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
    expect(session.startup.commands?.map((c) => c.name)).toEqual(['reload'])
    const initialPublishes = publishCalls

    // Simulate new command and model appearing on disk before /reload runs.
    commandList = [
      ...commandList,
      { name: 'fresh-prompt', description: 'Added on disk', source: 'prompt' }
    ]
    modelList = [...modelList, { provider: 'anthropic', id: 'claude-opus', reasoning: true }]

    void session.submit('msg-reload', 1_000, { type: 'prompt', message: '/reload', images: [] })
    await Promise.resolve()
    handlers.onRecord?.({
      type: 'extension_ui_request',
      id: 'st-1',
      method: 'setStatus',
      statusKey: PI_RELOAD_STATUS_KEY,
      statusText: 'reloaded'
    } satisfies JsonlRpcRecord)
    // Refresh waits for the prompt reply so Pi finishes post-session_start resource discovery first.
    expect(reloadedCalls).toBe(0)

    handlers.onRecord?.({
      type: 'response',
      command: 'prompt',
      success: true,
      data: { disposition: 'handled' }
    })
    await settle()

    expect(reloadedCalls).toBe(1)
    expect(session.startup.commands?.map((c) => c.name)).toEqual(['reload', 'fresh-prompt'])
    expect(publishCalls).toBeGreaterThan(initialPublishes)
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
    streaming = true
    handlers.onRecord?.({ type: 'agent_start' })
    void session.submit('msg-reload-busy', 2_000, {
      type: 'prompt',
      message: '/reload',
      images: []
    })
    await Promise.resolve()
    handlers.onRecord?.({
      type: 'extension_ui_request',
      id: 'st-2',
      method: 'setStatus',
      statusKey: PI_RELOAD_STATUS_KEY,
      statusText: 'error:Wait for the current response to finish before reloading.'
    })
    handlers.onRecord?.({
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
})
