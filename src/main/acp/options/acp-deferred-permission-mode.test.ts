import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from '../session/acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../session/acp-structured-session-adapter'
import { AcpAgentError } from '../transport/acp-errors'
import {
  applyAcpPermissionModeWithDeferral,
  deferAcpPermissionMode,
  disposeAcpPermissionMode,
  flushDeferredAcpPermissionMode,
  hasDeferredAcpPermissionMode,
  noteAcpDeferredPermissionActivity
} from './acp-deferred-permission-mode'
import { acpRunningPermission, type LivePermissionSession } from './acp-live-permission-mode'
import { AcpStructuredOptions } from './acp-structured-options'

const BUSY = 'Mode changes apply when the session is idle; try again after this turn.'
const SESSION = 'hermes-native-1'

function modeConfigOptions(currentValue: string) {
  return [
    {
      id: 'edit_approval_policy',
      name: 'Edits',
      category: 'mode' as const,
      type: 'select' as const,
      currentValue,
      options: [
        { value: 'ask', name: 'Ask' },
        { value: 'workspace_session', name: 'Accept edits' },
        { value: 'session', name: 'Full access' }
      ]
    }
  ]
}

function makeFakeSession(initialNativeMode: string) {
  let busy = true
  let failWith: Error | null = null
  const writes: string[] = []
  const options = new AcpStructuredOptions(HERMES_LAUNCH_SPEC.dialect)
  options.adoptSession({ configOptions: modeConfigOptions(initialNativeMode) }, 'loaded')
  const connection = {
    closed: false,
    exited: false,
    kept: null,
    setConfigOption: async (_configId: string, value: string | boolean) => {
      const next = String(value)
      writes.push(next)
      if (failWith) {
        throw failWith
      }
      if (busy) {
        throw new AcpAgentError(-32603, BUSY)
      }
      return { configOptions: modeConfigOptions(next) }
    }
  }
  const session: LivePermissionSession = {
    spec: HERMES_LAUNCH_SPEC,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only setConfigOption, closed, exited, and kept are read by permission writes.
    connection: connection as unknown as LivePermissionSession['connection'],
    options,
    permissionModes: HERMES_LAUNCH_SPEC.permissionModeConfig?.values,
    permission: 'ask',
    launchArgsGrantFullAccess: false
  }
  return {
    session,
    writes,
    setBusy: (next: boolean) => {
      busy = next
    },
    setFailure: (error: Error | null) => {
      failWith = error
    },
    close: () => {
      connection.closed = true
    }
  }
}

describe('deferred ACP permission mode lifecycle', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('applies a deferred mode when idle via usage_update, bounded backoff, or prompt turn end', async () => {
    vi.useFakeTimers()
    const applied: string[] = []
    const failed: unknown[] = []
    const fake = makeFakeSession('session')
    deferAcpPermissionMode(fake.session, 'ask', {
      timeoutMs: 5_000,
      isLive: () => true,
      onApplied: () => applied.push(String(acpRunningPermission(fake.session))),
      onFailed: (_mode, error) => failed.push(error)
    })

    // While Hermes stays busy, running mode still honestly reports 'full-access' (never lies).
    expect(acpRunningPermission(fake.session)).toBe('full-access')
    expect(fake.session.permission).toBe('ask')

    // Streaming chunks defer the initial quiet probe instead of hammering mid-turn.
    await vi.advanceTimersByTimeAsync(1_000)
    noteAcpDeferredPermissionActivity(fake.session, 'streaming')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fake.writes).toEqual([])

    // Once Hermes finishes and emits usage_update, the deferred mode applies promptly.
    fake.setBusy(false)
    noteAcpDeferredPermissionActivity(fake.session, 'settled')
    await vi.advanceTimersByTimeAsync(200)
    expect(fake.writes).toEqual(['ask'])
    expect(acpRunningPermission(fake.session)).toBe('ask')
    expect(fake.session.permission).toBe('ask')
    expect(applied).toEqual(['ask'])
    expect(failed).toEqual([])
    expect(hasDeferredAcpPermissionMode(fake.session)).toBe(false)
  })

  it('waits on turns.whenIdle while an Orca prompt is running, then applies immediately at turn end', async () => {
    let running = true
    const idle = Promise.withResolvers<void>()
    const fake = makeFakeSession('ask')
    const applied: string[] = []
    await applyAcpPermissionModeWithDeferral(
      fake.session,
      'full-access',
      { timeoutMs: 5_000 },
      {
        timeoutMs: 5_000,
        turns: {
          get running() {
            return running
          },
          whenIdle: () => idle.promise
        },
        isLive: () => true,
        onApplied: () => applied.push(String(acpRunningPermission(fake.session)))
      }
    )
    expect(fake.writes).toEqual(['session'])
    // Command auto-approval must NOT be elevated while Hermes still enforces 'ask'.
    expect(fake.session.permission).toBe('ask')
    expect(acpRunningPermission(fake.session)).toBe('ask')
    expect(hasDeferredAcpPermissionMode(fake.session, 'full-access')).toBe(true)

    running = false
    fake.setBusy(false)
    idle.resolve()
    await vi.waitFor(() => expect(applied).toEqual(['full-access']))
    expect(fake.writes).toEqual(['session', 'session'])
    expect(fake.session.permission).toBe('full-access')
    expect(acpRunningPermission(fake.session)).toBe('full-access')
  })

  it('uses last-write-wins when the user changes permission mode again mid-turn', async () => {
    vi.useFakeTimers()
    const fake = makeFakeSession('session')
    const hooks = { timeoutMs: 5_000, isLive: () => true }
    deferAcpPermissionMode(fake.session, 'ask', hooks)

    // User changes mind mid-turn from 'ask' to 'accept-edits'.
    await applyAcpPermissionModeWithDeferral(
      fake.session,
      'accept-edits',
      { timeoutMs: 5_000 },
      hooks
    )
    expect(hasDeferredAcpPermissionMode(fake.session, 'accept-edits')).toBe(true)

    fake.setBusy(false)
    await vi.advanceTimersByTimeAsync(5_100)
    expect(fake.writes).toEqual(['workspace_session', 'workspace_session'])
    expect(acpRunningPermission(fake.session)).toBe('accept-edits')
    expect(fake.session.permission).toBe('accept-edits')
  })

  it('cancels deferral when the user picks the already-enforced mode or own settings', async () => {
    vi.useFakeTimers()
    const fake = makeFakeSession('session')
    const hooks = { timeoutMs: 5_000, isLive: () => true }
    deferAcpPermissionMode(fake.session, 'ask', hooks)

    await applyAcpPermissionModeWithDeferral(
      fake.session,
      'full-access',
      { timeoutMs: 5_000 },
      hooks
    )
    expect(hasDeferredAcpPermissionMode(fake.session)).toBe(false)
    expect(fake.session.permission).toBe('full-access')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.writes).toEqual([])

    deferAcpPermissionMode(fake.session, 'ask', hooks)
    await applyAcpPermissionModeWithDeferral(fake.session, 'own', { timeoutMs: 5_000 }, hooks)
    expect(hasDeferredAcpPermissionMode(fake.session)).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fake.writes).toEqual([])
  })

  it('stops retrying and reports real non-busy errors when idle without lying about mode', async () => {
    vi.useFakeTimers()
    const fake = makeFakeSession('session')
    const failures: { mode: string; message: string }[] = []
    deferAcpPermissionMode(fake.session, 'ask', {
      timeoutMs: 5_000,
      isLive: () => true,
      onFailed: (mode, error) =>
        failures.push({ mode, message: error instanceof Error ? error.message : String(error) })
    })

    fake.setFailure(new AcpAgentError(-32602, 'invalid_params'))
    await vi.advanceTimersByTimeAsync(5_100)
    expect(failures).toEqual([{ mode: 'ask', message: 'invalid_params' }])
    expect(hasDeferredAcpPermissionMode(fake.session)).toBe(false)
    expect(acpRunningPermission(fake.session)).toBe('full-access')

    // No further retries after a non-busy error.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.writes).toEqual(['ask'])

    // A foreground flush before sending a prompt MUST throw on a non-busy error so no prompt runs under the wrong mode.
    const foreground = makeFakeSession('session')
    deferAcpPermissionMode(foreground.session, 'ask', { timeoutMs: 5_000, isLive: () => true })
    foreground.setFailure(new AcpAgentError(-32602, 'invalid_params'))
    await expect(
      flushDeferredAcpPermissionMode(foreground.session, { timeoutMs: 5_000 })
    ).rejects.toThrow('invalid_params')
    expect(hasDeferredAcpPermissionMode(foreground.session)).toBe(false)
    expect(acpRunningPermission(foreground.session)).toBe('full-access')
  })

  it('bounds retries and cleans up timers when disposed mid-turn', async () => {
    vi.useFakeTimers()
    const bounded = makeFakeSession('session')
    deferAcpPermissionMode(bounded.session, 'ask', { timeoutMs: 5_000, isLive: () => true })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    // Strictly bounded by DEFERRED_MAX_ATTEMPTS (6), never polls forever.
    expect(bounded.writes).toHaveLength(6)

    // Still flushes synchronously when a user sends a prompt after the session finally goes idle.
    bounded.setBusy(false)
    await flushDeferredAcpPermissionMode(bounded.session, { timeoutMs: 5_000 })
    expect(acpRunningPermission(bounded.session)).toBe('ask')
    expect(hasDeferredAcpPermissionMode(bounded.session)).toBe(false)

    // Disposing a session cancels pending retries cleanly with zero writes afterward.
    const disposed = makeFakeSession('session')
    deferAcpPermissionMode(disposed.session, 'ask', { timeoutMs: 5_000, isLive: () => true })
    disposeAcpPermissionMode(disposed.session)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disposed.writes).toEqual([])
  })
})

describe('Hermes mid-turn reopen end-to-end through AcpStructuredSessionAdapter', () => {
  const disposals: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const dispose of disposals.splice(0)) {
      await dispose()
    }
  })

  async function openReopenedHermes(initialNativeMode: string, wantedMode: 'ask' | 'full-access') {
    let busy = false
    let reopened = false
    let currentMode = initialNativeMode
    const order: string[] = []
    let agent = new AcpScriptedAgent()
    const bindAgent = (target: AcpScriptedAgent) => {
      target.on('initialize', (request) =>
        target.reply(request, {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true }
        })
      )
      target.on('session/new', (request) =>
        target.reply(request, {
          sessionId: SESSION,
          configOptions: modeConfigOptions(currentMode)
        })
      )
      target.on('session/load', (request) =>
        target.reply(request, { configOptions: modeConfigOptions(currentMode) })
      )
      target.on('session/set_config_option', (request) => {
        const params = request.params
        const value =
          typeof params === 'object' &&
          params !== null &&
          'value' in params &&
          typeof params.value === 'string'
            ? params.value
            : ''
        if (reopened) {
          order.push(`mode:${value}`)
        }
        if (busy) {
          target.fail(request, -32603, BUSY)
          return
        }
        currentMode = value
        target.reply(request, { configOptions: modeConfigOptions(value) })
      })
      target.on('session/prompt', (request) => {
        if (reopened) {
          order.push('prompt')
        }
        target.reply(request, { stopReason: 'end_turn' })
      })
    }
    bindAgent(agent)
    const launch = async (input: { permissionMode?: string }) => ({
      spec: HERMES_LAUNCH_SPEC,
      command: HERMES_LAUNCH_SPEC.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: input.permissionMode === 'full-access',
      resume: reopened
        ? {
            sessionId: SESSION,
            key: 'hermes-resume-key',
            mayBeUnsaved: async () => false,
            lossKeys: []
          }
        : null
    })
    let host: StructuredAgentSessionHost | undefined
    let spawns = 0
    const adapter = new AcpStructuredSessionAdapter({
      spec: HERMES_LAUNCH_SPEC,
      resolveLaunch: launch,
      readLaunch: () => launch({}),
      dataDirectory: tmpdir(),
      readProcessStartTime: async () => 1,
      stopGraceMs: 50,
      connect: (input, options) => {
        spawns += 1
        return new FakeAcpChild(input, options, agent)
      },
      onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
      onEvent: (event) => host?.handleAdapterEvent(event)
    })
    const agents = new StructuredAgentRegistry([
      { definition: acpStructuredAgentDefinition(HERMES_LAUNCH_SPEC), adapter }
    ])
    const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
    const rig = await createQueuedMessageTestRig({
      attach: {
        provider: 'hermes',
        agent: 'hermes',
        providerHandle: undefined,
        accountHome: {
          variable: 'HERMES_HOME',
          path: join(tmpdir(), 'hermes-home')
        }
      },
      hostDeps: { agents, adapter: router }
    })
    host = rig.host
    disposals.push(async () => {
      await router.closeAll()
      await rig.dispose()
      agent.close()
    })
    // Establish the saved Hermes session handle on the first run, then evict the idle child.
    const initial = rig.send('Initial turn.')
    expect(await initial.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await rig.submission(initial.id)).toMatchObject({ dispatchState: 'accepted' })
    })
    const { lifetime } = rig.host.collaboratorsForTests()
    await rig.host.serialize(HOST_TEST_SESSION, () =>
      lifetime.stopAgent(HOST_TEST_SESSION, { cause: 'evict', resting: true })
    )
    agent.close()

    // Reopen while Hermes gateway is mid-turn under `initialNativeMode` and Orca wants `wantedMode`.
    agent = new AcpScriptedAgent()
    bindAgent(agent)
    currentMode = initialNativeMode
    reopened = true
    busy = true
    const restFence = rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    const setOp = hostTestOperationId()
    const switched = await rig.host.setOption(QUEUED_RIG_CALLER, {
      envelope: {
        sessionId: HOST_TEST_SESSION,
        clientOperationId: setOp,
        expectedRuntimeFence: restFence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.setOption',
          sessionId: HOST_TEST_SESSION,
          fields: { key: 'permissionMode', value: wantedMode }
        })
      },
      key: 'permissionMode',
      value: wantedMode
    })
    expect(switched).toMatchObject({ ok: true })
    const attach = await rig.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(restFence, {
        provider: 'hermes',
        agent: 'hermes',
        providerHandle: undefined,
        accountHome: {
          variable: 'HERMES_HOME',
          path: join(tmpdir(), 'hermes-home')
        }
      })
    )
    expect(attach).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.child?.phase).toBe(
        'ready'
      )
    })
    const fence = rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    return {
      rig,
      adapter,
      fence,
      order,
      spawns: () => spawns,
      setBusy: (next: boolean) => {
        busy = next
      }
    }
  }

  it('reopens mid-turn, reports the actual enforced mode, rejects sends while still busy, and flushes in-place before the next prompt without restarting', async () => {
    const chat = await openReopenedHermes('session', 'ask')
    // Attach succeeded despite busy refusal during reopen (2 spawns total: initial + reopen).
    expect(chat.spawns()).toBe(2)
    expect(chat.adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('full-access')
    expect(chat.adapter.permissionModeRequiresAcquisition(HOST_TEST_SESSION, 'ask')).toBe(false)
    expect(chat.order).toEqual(['mode:ask'])

    // While Hermes is STILL busy, sending a prompt rejects cleanly BEFORE session/prompt
    // without killing or restarting the live session.
    const blocked = chat.rig.send('Too early.', undefined, { fence: chat.fence })
    expect(await blocked.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(blocked.id)).toMatchObject({ dispatchState: 'rejected' })
    })
    expect(chat.spawns()).toBe(2)
    expect(chat.order).toEqual(['mode:ask', 'mode:ask'])
    expect(chat.adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('full-access')

    // Now Hermes finishes its external turn and goes idle; user retries sending a prompt.
    chat.setBusy(false)
    const send = chat.rig.send('Proceed now.', undefined, { fence: chat.fence })
    expect(await send.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(send.id)).toMatchObject({ dispatchState: 'accepted' })
    })
    // Mode change landed in-place (ZERO restarts!) strictly BEFORE session/prompt was dispatched.
    expect(chat.spawns()).toBe(2)
    expect(chat.order).toEqual(['mode:ask', 'mode:ask', 'mode:ask', 'prompt'])
    expect(chat.adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('ask')
    expect(chat.adapter.permissionModeRequiresAcquisition(HOST_TEST_SESSION, 'ask')).toBe(false)
  })
})
