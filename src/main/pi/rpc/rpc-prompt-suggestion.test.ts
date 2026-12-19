import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionPromptSuggestion } from '../../../shared/agent-session/agent-session-wire'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { buildPiRpcLaunch } from './launch/rpc-launch'
import { piScriptedChild } from './pi-scripted-child.test-fixture'
import { readPiPromptSuggestionFrame } from './rpc-prompt-suggestion'
import { PiRpcSessionAdapter } from './rpc-session-adapter'

const frame = (widgetLines: unknown, widgetKey = 'orca.promptSuggestion') => ({
  type: 'extension_ui_request',
  id: 'w1',
  method: 'setWidget',
  widgetKey,
  widgetLines
})

describe('readPiPromptSuggestionFrame', () => {
  it('reads the first non-empty line as plain text, without terminal styling', () => {
    expect(
      readPiPromptSuggestionFrame(frame(['', '\u001b[2mRun the tests first\u001b[22m', 'second']))
    ).toBe('Run the tests first')
    expect(readPiPromptSuggestionFrame(frame(['ok\u001b]52;c;Zm9v\u0007\r']))).toBe('ok')
    expect(readPiPromptSuggestionFrame(frame(['Run\tthe tests']))).toBe('Run the tests')
    expect(readPiPromptSuggestionFrame(frame(['\r\nfirst\nsecond line']))).toBe('first')
  })

  it('treats no lines as a clear and ignores every other frame', () => {
    expect(readPiPromptSuggestionFrame(frame(undefined))).toBeNull()
    expect(readPiPromptSuggestionFrame(frame([]))).toBeNull()
    expect(readPiPromptSuggestionFrame(frame(['todo'], 'my-ext'))).toBeUndefined()
    expect(readPiPromptSuggestionFrame({ ...frame(['x']), method: 'notify' })).toBeUndefined()
  })
})

async function openPiChat() {
  const child = piScriptedChild()
  child.holdHandshakes = false
  const { resolvePiLaunch, openPiConnection, readProcessStartTime } = child.deps
  if (!resolvePiLaunch || !openPiConnection) {
    throw new Error('Pi requires a scripted launch and transport')
  }
  const published: (AgentSessionPromptSuggestion | null)[] = []
  let settled = Promise.withResolvers<void>()
  const adapter = new PiRpcSessionAdapter({
    resolveLaunch: resolvePiLaunch,
    openConnection: (launch, handlers) =>
      openPiConnection(launch, {
        ...handlers,
        onRecord: (frame) => {
          // An extension's agent_end handler: Pi writes its widget before the agent_end line.
          if (frame.type === 'agent_end') {
            handlers.onRecord?.({
              type: 'extension_ui_request',
              id: `w${published.length}`,
              method: 'setWidget',
              widgetKey: 'orca.promptSuggestion',
              widgetLines: ['\u001b[2mRun the tests first\u001b[22m']
            })
          }
          handlers.onRecord?.(frame)
        }
      }),
    readProcessStartTime,
    promptSuggestions: () => true,
    logger: recordingStructuredAgentSessionLogger().logger,
    onLifecycle: () => {},
    onSettled: () => settled.resolve()
  })
  const { acquisitionGeneration } = await adapter.acquire({
    identity: {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'local',
      agent: 'pi',
      providerHandle: null
    },
    fence: 1,
    spawnToken: 'spawn',
    events: {
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {},
      setPromptSuggestion: (suggestion) => published.push(suggestion),
      tryAppendTransition: (transition) => {
        transition.onResolved?.(transition.steps.map(() => ({ kind: 'committed', wrote: true })))
        transition.onPublished?.()
        return { accepted: true }
      }
    }
  })
  await adapter.open({
    sessionId: 'chat',
    fence: 1,
    acquisitionGeneration,
    signal: new AbortController().signal
  })
  const turn = async (clientMessageId: string) => {
    settled = Promise.withResolvers<void>()
    await adapter.dispatch({
      sessionId: 'chat',
      fence: 1,
      clientMessageId,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
    })
    await settled.promise
    await vi.waitFor(() => expect(adapter.holdsDispatch('chat')).toBe(false))
  }
  return { adapter, published, turn }
}

describe('Pi prompt suggestion in a chat', () => {
  it('keeps a guess sent before agent_end past the turn, and clears it when the next turn opens', async () => {
    const { adapter, published, turn } = await openPiChat()
    try {
      await turn('message-1')
      expect(published.at(-1)).toMatchObject({ text: 'Run the tests first' })
      const before = published.length
      await turn('message-2')
      expect(published[before]).toBeNull()
      expect(published.at(-1)).toMatchObject({ text: 'Run the tests first' })
    } finally {
      await adapter.closeAll()
    }
  })
})

describe('Pi launch advertises the suggestion widget only when Suggested prompts is on', () => {
  const inherited = { PATH: '/usr/bin', ORCA_PI_PROMPT_SUGGESTION_WIDGET: 'orca.promptSuggestion' }

  it('drops an inherited value when the setting is off', () => {
    const launch = buildPiRpcLaunch({ command: 'pi', cwd: '/w', fullAccess: true, env: inherited })
    expect(launch.env).toEqual({ PATH: '/usr/bin' })
    expect(launch.envToDelete).toContain('ORCA_PI_PROMPT_SUGGESTION_WIDGET')
  })

  it('sets it when the setting is on', () => {
    const launch = buildPiRpcLaunch({
      command: 'pi',
      cwd: '/w',
      fullAccess: true,
      env: { PATH: '/usr/bin' },
      promptSuggestionWidget: true
    })
    expect(launch.env?.ORCA_PI_PROMPT_SUGGESTION_WIDGET).toBe('orca.promptSuggestion')
    expect(launch.envToDelete).not.toContain('ORCA_PI_PROMPT_SUGGESTION_WIDGET')
  })
})
