import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import * as teardown from '../../crash-reporting/process-exits/expected-teardown-state'
import type { JsonlRpcAgentConnectionOptions } from '../../jsonl-rpc/agent-connection'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import { piScriptedChild } from './pi-scripted-child.test-fixture'
import { PiRpcSession } from './rpc-session'

const code = 0x40010004
const at = 1_700_000_000_000

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function exited(
  options: {
    platform?: NodeJS.Platform
    startup?: boolean
    expected?: boolean
    status?: Partial<ProviderProcessExit>
    ending?: boolean
  } = {}
) {
  vi.useFakeTimers({ now: at })
  const ending = vi
    .spyOn(teardown, 'isSystemSessionEnding')
    .mockReturnValue(options.ending ?? false)
  const child = piScriptedChild()
  child.holdHandshakes = false
  const onLifecycle = vi.fn()
  const observeExit = vi.fn()
  let onExit: JsonlRpcAgentConnectionOptions['onExit']
  const launch = { command: 'pi', cwd: tmpdir() }
  const session = new PiRpcSession(
    {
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
        observeExit,
        tryAppendTransition: () => ({ accepted: true })
      }
    },
    'generation',
    { ...launch, args: ['--mode', 'rpc'] },
    {
      platform: options.platform ?? 'win32',
      logger: recordingStructuredAgentSessionLogger().logger,
      onLifecycle,
      onSettled: () => {},
      openConnection: (spec, handlers) => {
        onExit = handlers.onExit
        return child.deps.openPiConnection!(spec, { ...handlers, onExit: undefined })
      }
    },
    { ...launch, fullAccess: false, previous: null }
  )
  if (!options.startup) {
    await session.open(new AbortController().signal)
  }
  await session.connection.close()
  const error = new Error('original exit')
  onExit!(error, {
    expected: options.expected ?? false,
    exit: { code, signal: null, processless: false, ...options.status }
  })
  return { session, error, ending, onLifecycle, observeExit }
}

it('preserves the original exit until the deadline, then publishes it once', async () => {
  const { session, error, onLifecycle, observeExit } = await exited()
  expect(session.failure).toBe(error)
  await vi.advanceTimersByTimeAsync(9_999)
  expect(observeExit).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  await session.drainObservedExit()
  expect(onLifecycle.mock.calls).toEqual([
    [expect.objectContaining({ observedAt: at, reason: error.message, cause: 'unexpected-exit' })]
  ])
  expect(observeExit).toHaveBeenCalledWith(session.heldSends, at)
})

it.each([false, true])(
  'leaves the turn alone at session end (already ending: %s)',
  async (already) => {
    const { session, ending, onLifecycle, observeExit } = await exited({ ending: already })
    ending.mockReturnValue(true)
    await vi.advanceTimersByTimeAsync(already ? 0 : 10_000)
    await session.drainObservedExit()
    await session.retire()
    expect(observeExit).not.toHaveBeenCalled()
    expect(onLifecycle).not.toHaveBeenCalled()
  }
)

it('a late RPC failure cannot release the hold, but teardown can drain it', async () => {
  const { session, error, onLifecycle, observeExit } = await exited()
  session.fail(new Error('idle check failed'))
  expect(observeExit).not.toHaveBeenCalled()
  await session.drainObservedExit()
  expect(onLifecycle.mock.calls).toEqual([
    [expect.objectContaining({ observedAt: at, reason: error.message, cause: 'unexpected-exit' })]
  ])
})

it('publishes immediately on close without reclassifying the exit', async () => {
  const { session, onLifecycle, observeExit } = await exited()
  expect(observeExit).not.toHaveBeenCalled()
  await session.close()
  await session.drainObservedExit()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(onLifecycle.mock.calls).toEqual([
    [expect.objectContaining({ observedAt: at, cause: 'unexpected-exit' })]
  ])
})

it.each([
  { status: { code: 1 } },
  { expected: true },
  { startup: true },
  { platform: 'linux' as const },
  { status: { processless: true } },
  { status: { ownerLost: true as const } },
  { status: { outcomeLost: true as const } },
  { status: { relayStop: 'closed' as const } }
])('does not delay other exits: %j', async (options) => {
  const { session, observeExit, onLifecycle } = await exited(options)
  expect(observeExit).toHaveBeenCalledWith(session.heldSends, at)
  await session.drainObservedExit()
  expect(onLifecycle).toHaveBeenCalledTimes(1)
})
