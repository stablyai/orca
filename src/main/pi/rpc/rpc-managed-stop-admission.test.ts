import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import * as teardown from '../../crash-reporting/process-exits/expected-teardown-state'
import { bindOrcadStopTerminalAdmission } from '../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import {
  TerminalUpdateAdmission,
  TerminalUpdateAdmissionClosedError
} from '../../runtime/terminal/stop/terminal-update-admission'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { piScriptedChild } from './pi-scripted-child.test-fixture'
import { PiRpcSession } from './rpc-session'
import { PiRpcSessionAdapter } from './rpc-session-adapter'

const input: StructuredAgentSessionAcquireInput = {
  identity: {
    sessionId: 'session-test',
    workspaceId: 'workspace-test',
    hostId: 'local',
    agent: 'pi',
    providerHandle: null
  },
  fence: 1,
  spawnToken: 'spawn-test',
  events: {
    appendItem: () => {},
    appendTombstone: () => {},
    publish: () => {},
    tryAppendTransition: () => ({ accepted: true })
  }
}

afterEach(() => vi.useRealTimers())

it('refuses a closed Pi launch and counts an admitted child until its spawn settles', async () => {
  vi.useFakeTimers()
  const admission = new TerminalUpdateAdmission(async () => [])
  bindOrcadStopTerminalAdmission(admission)
  const spawned = Promise.withResolvers<void>()
  const atSpawn = Promise.withResolvers<void>()
  const child = piScriptedChild({ spawned: spawned.promise })
  const { resolvePiLaunch, openPiConnection, readProcessStartTime } = child.deps
  if (!resolvePiLaunch || !openPiConnection) {
    throw new Error('Pi requires a scripted launch and transport')
  }
  const adapter = new PiRpcSessionAdapter({
    resolveLaunch: resolvePiLaunch,
    openConnection: (launch, handlers) => {
      const connection = openPiConnection(launch, handlers)
      atSpawn.resolve()
      return connection
    },
    readProcessStartTime,
    logger: recordingStructuredAgentSessionLogger().logger,
    onLifecycle: () => {},
    onSettled: () => {}
  })

  admission.close(60_000, 'first')
  await expect(adapter.acquire(input)).rejects.toMatchObject({
    cause: expect.any(TerminalUpdateAdmissionClosedError)
  })
  expect(child.spawns()).toBe(0)
  admission.close(0, 'first')

  const withdrawn = new AbortController()
  const abortAfterAdmission = new TerminalUpdateAdmission(async () => [])
  const admit = abortAfterAdmission.admit.bind(abortAfterAdmission)
  vi.spyOn(abortAfterAdmission, 'admit').mockImplementation(async (id) => {
    const lease = await admit(id)
    withdrawn.abort()
    return lease
  })
  bindOrcadStopTerminalAdmission(abortAfterAdmission)
  await expect(adapter.acquire({ ...input, signal: withdrawn.signal })).rejects.toThrow(
    'Pi closed while starting'
  )
  expect(child.spawns()).toBe(0)
  await expect(abortAfterAdmission.waitForSpawnsToSettle(0)).resolves.toBe(true)

  bindOrcadStopTerminalAdmission(admission)
  const launch = adapter.acquire(input)
  try {
    await expect(Promise.race([atSpawn.promise, launch])).resolves.toBeUndefined()
    admission.close(60_000, 'second')
    const expiredCensus = admission.waitForSpawnsToSettle(10)
    await vi.advanceTimersByTimeAsync(10)
    await expect(expiredCensus).resolves.toBe(false)
    const settlingCensus = admission.waitForSpawnsToSettle(10)
    spawned.resolve()
    await expect(settlingCensus).resolves.toBe(true)
    await launch
    expect(child.spawns()).toBe(1)
  } finally {
    spawned.resolve()
    await launch.catch(() => undefined)
    await adapter.closeAll()
  }
})

it('refuses a live batch at the Pi wire when its turn has ended', async () => {
  bindOrcadStopTerminalAdmission(new TerminalUpdateAdmission(async () => []))
  const child = piScriptedChild()
  child.holdHandshakes = false
  const adapter = new PiRpcSessionAdapter({
    resolveLaunch: child.deps.resolvePiLaunch!,
    openConnection: child.deps.openPiConnection!,
    readProcessStartTime: child.deps.readProcessStartTime,
    logger: recordingStructuredAgentSessionLogger().logger,
    onLifecycle: () => {},
    onSettled: () => {}
  })
  const base = { sessionId: input.identity.sessionId, fence: 1 }
  const blocks = [{ type: 'text' as const, text: 'batch' }]
  const body = { kind: 'message' as const, role: 'user' as const, blocks }
  try {
    const { acquisitionGeneration } = await adapter.acquire(input)
    await adapter.open({ ...base, acquisitionGeneration, signal: new AbortController().signal })
    expect(
      await adapter.dispatch({ ...base, clientMessageId: 'batch', liveTurnId: 'ended', body })
    ).toMatchObject({ state: 'rejected', rejection: { neverReachedAgent: true } })
    expect(child.prompts()).toEqual([])
  } finally {
    await adapter.closeAll()
  }
})

it('keeps a running Pi turn and its pending question for restart when Windows ends Pi before the desktop', async () => {
  const child = piScriptedChild()
  child.holdHandshakes = false
  child.completeTurns = false
  const launch = { command: 'pi', cwd: tmpdir() }
  const session = new PiRpcSession(
    input,
    'g',
    { ...launch, args: ['--mode', 'rpc'] },
    {
      logger: recordingStructuredAgentSessionLogger().logger,
      onLifecycle: () => {},
      onSettled: () => {},
      openConnection: (spec, handlers) =>
        child.deps.openPiConnection!(spec, {
          ...handlers,
          onExit: (error, { exit }) =>
            handlers.onExit?.(error, { expected: false, exit: { ...exit, code: 0x40010004 } })
        })
    },
    { ...launch, fullAccess: false, previous: null }
  )
  const ending = vi.spyOn(teardown, 'isSystemSessionEnding').mockReturnValue(false)
  try {
    await session.open(new AbortController().signal)
    await session.submit('request', Date.now(), { type: 'prompt', message: 'Review' })
    session.dialogs.receive({
      type: 'extension_ui_request',
      method: 'confirm',
      id: 'approval',
      title: 'Question',
      message: 'Continue?'
    })
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
    child.exitHandshake!('Windows ended Pi')
    ending.mockReturnValue(true)
    await session.drainObservedExit()
    expect(session.dialogs.hasPending).toBe(true)
    expect(session.lane.openTurnId).toBe('p:session-test:run%3Ag%3A1')
  } finally {
    vi.unstubAllGlobals()
    ending.mockRestore()
    await session.close()
    await session.retire()
  }
})
