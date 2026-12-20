import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { acpLaunchPermission } from '../launch/acp-launch-permission-modes'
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
  acpPermissionModeRequiresAcquisition,
  applyAcpPermissionModeWithDeferral,
  deferAcpPermissionMode,
  disposeAcpPermissionMode,
  flushDeferredAcpPermissionMode,
  hasDeferredAcpPermissionMode,
  noteAcpDeferredPermissionActivity
} from './acp-deferred-permission-mode'
import {
  acpModeTakesLive,
  acpRunningPermission,
  type LivePermissionSession
} from './acp-live-permission-mode'
import { acpPermissionModeSettled } from './acp-handshake-permission-mode'
import { acpAdoptedEnforcedMode, setAcpAdoptedEnforcedMode } from './acp-adopted-permission-mode'
import { settleAcpPermissionTransition } from '../turns/acp-structured-stop'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { AcpStructuredOptions } from './acp-structured-options'

const BUSY = 'Mode changes apply when the session is idle; try again after this turn.'
const SESSION = 'hermes-native-1'

const HERMES_SELECTOR = {
  spec: HERMES_LAUNCH_SPEC,
  id: 'edit_approval_policy',
  choices: [
    { value: 'ask', name: 'Ask' },
    { value: 'workspace_session', name: 'Accept edits' },
    { value: 'session', name: 'Full access' }
  ]
}

const ANTIGRAVITY_SELECTOR = {
  spec: ANTIGRAVITY_LAUNCH_SPEC,
  id: 'mode',
  choices: [
    { value: 'default', name: 'Ask' },
    { value: 'accept-edits', name: 'Accept edits' },
    { value: 'auto', name: 'Auto' }
  ]
}

const ANTIGRAVITY_SELECTOR_WITHOUT_AUTO = {
  ...ANTIGRAVITY_SELECTOR,
  choices: ANTIGRAVITY_SELECTOR.choices.filter((choice) => choice.value !== 'auto')
}

function modeConfigOptions(currentValue: string, selector = HERMES_SELECTOR) {
  return [
    {
      id: selector.id,
      name: 'Edits',
      category: 'mode' as const,
      type: 'select' as const,
      currentValue,
      options: selector.choices
    }
  ]
}

function makeFakeSession(initialNativeMode: string, selector = HERMES_SELECTOR) {
  let busy = true
  let failWith: Error | null = null
  let handler:
    | ((value: string) => Promise<{ configOptions: ReturnType<typeof modeConfigOptions> }>)
    | null = null
  const writes: string[] = []
  const options = new AcpStructuredOptions(selector.spec.dialect)
  options.adoptSession({ configOptions: modeConfigOptions(initialNativeMode, selector) }, 'loaded')
  const connection = {
    closed: false,
    exited: false,
    kept: null,
    setConfigOption: async (_configId: string, value: string | boolean) => {
      const next = String(value)
      writes.push(next)
      if (handler) {
        return handler(next)
      }
      if (failWith) {
        throw failWith
      }
      if (busy) {
        throw new AcpAgentError(-32603, BUSY)
      }
      return { configOptions: modeConfigOptions(next, selector) }
    }
  }
  const session: LivePermissionSession = {
    spec: selector.spec,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only setConfigOption, closed, exited, and kept are read by permission writes.
    connection: connection as unknown as LivePermissionSession['connection'],
    options,
    permissionModes: selector.spec.permissionModeConfig?.values,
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
    setHandler: (
      next:
        | ((value: string) => Promise<{ configOptions: ReturnType<typeof modeConfigOptions> }>)
        | null
    ) => {
      handler = next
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

  function sharedAntigravitySession(
    launchedFullAccess: boolean,
    initialNativeMode = 'default',
    selector = ANTIGRAVITY_SELECTOR
  ) {
    const fake = makeFakeSession(initialNativeMode, selector)
    const launch = launchedFullAccess ? 'full-access' : 'ask'
    const sharedSpec = {
      ...ANTIGRAVITY_LAUNCH_SPEC,
      sharedServer: { stripArgs: ['--dangerously-skip-permissions'] }
    }
    Object.assign(
      fake.session,
      { spec: sharedSpec },
      acpLaunchPermission(sharedSpec, launchedFullAccess, launch)
    )
    Object.assign(fake.session.connection, { shared: true })
    fake.setBusy(false)
    return fake
  }

  it('confirms Auto on a shared Antigravity session whose process-wide full-access flag was stripped', async () => {
    const fake = sharedAntigravitySession(true)
    expect(acpRunningPermission(fake.session)).toBe('full-access')
    expect(acpModeTakesLive(fake.session, 'auto')).toBe(true)
    await applyAcpPermissionModeWithDeferral(fake.session, 'auto', { timeoutMs: 5000 })
    expect(fake.writes).toEqual(['auto'])
    expect(acpRunningPermission(fake.session)).toBe('auto')
    expect(fake.session.permission).toBe('auto')
    await applyAcpPermissionModeWithDeferral(fake.session, 'full-access', { timeoutMs: 5000 })
    expect(fake.writes).toEqual(['auto', 'default'])
    expect(acpRunningPermission(fake.session)).toBe('full-access')
    Object.assign(fake.session.connection, { shared: undefined })
    expect(acpModeTakesLive(fake.session, 'auto')).toBe(false)
  })

  it('keeps a shared Antigravity session launched in Ask from taking Full access live', async () => {
    const fake = sharedAntigravitySession(false)
    expect(acpRunningPermission(fake.session)).toBe('ask')
    expect(acpModeTakesLive(fake.session, 'full-access')).toBe(false)
    await applyAcpPermissionModeWithDeferral(fake.session, 'full-access', { timeoutMs: 5000 })
    expect(fake.writes).toEqual([])
    expect(acpRunningPermission(fake.session)).toBe('ask')
    expect(fake.session.permission).toBe('ask')
  })

  it('refuses shared Auto when the selector omits it, including a matching cached value', async () => {
    for (const initialMode of ['default', 'auto']) {
      const fake = sharedAntigravitySession(true, initialMode, ANTIGRAVITY_SELECTOR_WITHOUT_AUTO)
      await expect(
        applyAcpPermissionModeWithDeferral(fake.session, 'auto', { timeoutMs: 5000 })
      ).rejects.toThrow('did not offer auto')
      await expect(
        flushDeferredAcpPermissionMode(fake.session, { timeoutMs: 5000 })
      ).rejects.toThrow('did not offer auto')
      expect(fake.session.permissionModes).toEqual({ 'full-access': 'default' })
      expect(fake.writes).toEqual([])
    }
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

    // No further retries after a non-busy error, but the send gate STILL rejects until superseded.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fake.writes).toEqual(['ask'])
    await expect(
      flushDeferredAcpPermissionMode(fake.session, { timeoutMs: 5_000 })
    ).rejects.toThrow('invalid_params')

    // Picking the already-enforced mode clears the failed pick so sends can proceed again.
    fake.setFailure(null)
    fake.setBusy(false)
    await applyAcpPermissionModeWithDeferral(fake.session, 'full-access', { timeoutMs: 5_000 })
    await expect(
      flushDeferredAcpPermissionMode(fake.session, { timeoutMs: 5_000 })
    ).resolves.toBeUndefined()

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

  it('never restores full-access command approval when a stricter pick supersedes an in-flight write', async () => {
    const fake = makeFakeSession('ask')
    const fullReply = Promise.withResolvers<{
      configOptions: ReturnType<typeof modeConfigOptions>
    }>()
    fake.setHandler(async (value) => {
      if (value === 'session') {
        return fullReply.promise
      }
      throw new AcpAgentError(-32602, 'invalid_params')
    })

    const fullWrite = applyAcpPermissionModeWithDeferral(fake.session, 'full-access', {
      timeoutMs: 5_000
    })
    await vi.waitFor(() => expect(fake.writes).toEqual(['session']))
    // User picks a stricter mode while the full-access RPC is still in flight.
    const askWrite = applyAcpPermissionModeWithDeferral(fake.session, 'ask', {
      timeoutMs: 5_000
    })
    fullReply.resolve({ configOptions: modeConfigOptions('session') })
    await fullWrite
    await expect(askWrite).rejects.toThrow('invalid_params')
    // Even though Hermes confirmed 'session' and 'ask' failed, command auto-approval must stay off.
    expect(fake.session.permission).toBe('ask')
    expect(acpRunningPermission(fake.session)).toBe('full-access')
  })

  it('invalidates cached running mode when a reply does not confirm the requested mode', async () => {
    const fake = makeFakeSession('ask')
    fake.setHandler(async () => ({ configOptions: [] }))
    await expect(
      applyAcpPermissionModeWithDeferral(fake.session, 'full-access', { timeoutMs: 5_000 })
    ).rejects.toThrow('Permission mode could not be confirmed')
    expect(acpRunningPermission(fake.session)).toBeNull()

    // Selecting 'ask' afterward must still send an RPC instead of trusting the stale cache.
    fake.setHandler(null)
    fake.setBusy(false)
    await applyAcpPermissionModeWithDeferral(fake.session, 'ask', { timeoutMs: 5_000 })
    expect(fake.writes).toEqual(['session', 'ask'])
  })

  it('coalesces settled hints during slow writes and enforces the background retry ceiling', async () => {
    vi.useFakeTimers()
    const fake = makeFakeSession('session')
    const pending: { current: PromiseWithResolvers<never> | null } = { current: null }
    fake.setHandler(() => {
      pending.current = Promise.withResolvers<never>()
      return pending.current.promise
    })
    deferAcpPermissionMode(fake.session, 'ask', { timeoutMs: 5_000, isLive: () => true })

    // Drive through all 6 normal attempts + settled hint bursts while writes are slow.
    for (let i = 0; i < 6; i += 1) {
      await vi.advanceTimersByTimeAsync(31_000)
      expect(fake.writes).toHaveLength(i + 1)
      // Three settled updates spaced >150ms apart while the write is still in flight must NOT queue extra RPCs.
      for (let burst = 0; burst < 3; burst += 1) {
        noteAcpDeferredPermissionActivity(fake.session, 'settled')
        await vi.advanceTimersByTimeAsync(200)
      }
      expect(fake.writes).toHaveLength(i + 1)
      pending.current?.reject(new AcpAgentError(-32603, BUSY))
      await Promise.resolve()
      await Promise.resolve()
    }
    // Coalesced settled hint triggers at most DEFERRED_MAX_SETTLED_TRIGGERS (2) extra attempts, never more.
    for (let extra = 0; extra < 4; extra += 1) {
      noteAcpDeferredPermissionActivity(fake.session, 'settled')
      await vi.advanceTimersByTimeAsync(200)
      if (fake.writes.length > 6 + extra) {
        pending.current?.reject(new AcpAgentError(-32603, BUSY))
        await Promise.resolve()
        await Promise.resolve()
      }
    }
    expect(fake.writes).toHaveLength(8)
  })

  it('keeps waiting in flushDeferredAcpPermissionMode when a newer pick supersedes a busy flush', async () => {
    const fake = makeFakeSession('session')
    const firstWrite = Promise.withResolvers<never>()
    fake.setHandler(async (value) => {
      if (value === 'ask') {
        return firstWrite.promise
      }
      throw new AcpAgentError(-32603, BUSY)
    })
    const hooks = { timeoutMs: 5_000, isLive: () => true }
    deferAcpPermissionMode(fake.session, 'ask', hooks)

    const flushing = flushDeferredAcpPermissionMode(fake.session, { timeoutMs: 5_000 })
    await vi.waitFor(() => expect(fake.writes).toEqual(['ask']))

    // User picks accept-edits while the foreground flush for ask is in flight.
    const newerPick = applyAcpPermissionModeWithDeferral(
      fake.session,
      'accept-edits',
      { timeoutMs: 5_000 },
      hooks
    )
    firstWrite.reject(new AcpAgentError(-32603, BUSY))
    await newerPick
    // The flush must NOT resolve while accept-edits is still busy; it must reject.
    await expect(flushing).rejects.toThrow(BUSY)
    expect(fake.writes).toEqual(['ask', 'workspace_session', 'workspace_session'])
  })

  it('waits for writes queued during acpPermissionWritesSettled before flush resolves', async () => {
    const fake = makeFakeSession('ask')
    const firstWrite = Promise.withResolvers<{
      configOptions: ReturnType<typeof modeConfigOptions>
    }>()
    const secondWrite = Promise.withResolvers<{
      configOptions: ReturnType<typeof modeConfigOptions>
    }>()
    fake.setHandler(async (value) => {
      if (value === 'session') {
        return firstWrite.promise
      }
      return secondWrite.promise
    })

    const initialPick = applyAcpPermissionModeWithDeferral(fake.session, 'full-access', {
      timeoutMs: 5_000
    })
    await vi.waitFor(() => expect(fake.writes).toEqual(['session']))

    let flushed = false
    const flushing = flushDeferredAcpPermissionMode(fake.session, { timeoutMs: 5_000 }).then(() => {
      flushed = true
    })

    // Queue a stricter pick WHILE flush is awaiting the first write.
    const newerPick = applyAcpPermissionModeWithDeferral(fake.session, 'ask', {
      timeoutMs: 5_000
    })
    firstWrite.resolve({ configOptions: modeConfigOptions('session') })
    await initialPick
    await vi.waitFor(() => expect(fake.writes).toEqual(['session', 'ask']))
    // Flush must STILL be waiting while the newer 'ask' write is in flight.
    expect(flushed).toBe(false)

    secondWrite.resolve({ configOptions: modeConfigOptions('ask') })
    await newerPick
    await flushing
    expect(flushed).toBe(true)
    expect(acpRunningPermission(fake.session)).toBe('ask')
  })

  it('does not overwrite a newer pick when settleAcpPermissionTransition wakes after turn end', async () => {
    const fake = makeFakeSession('ask')
    let running = true
    const idle = Promise.withResolvers<void>()
    const hooks = { timeoutMs: 5_000, isLive: () => true }
    const session = Object.assign(fake.session, {
      fence: 1,
      ended: false,
      closeRequested: false,
      lane: { openTurnId: null, whenTurnLeaves: () => Promise.resolve() },
      turns: {
        get running() {
          return running
        },
        holdsSteers: false,
        interruptForPermissionTransition: () => {
          // User picks a stricter mode while waiting for the turn to settle.
          void applyAcpPermissionModeWithDeferral(fake.session, 'ask', { timeoutMs: 5_000 }, hooks)
          running = false
          fake.setBusy(false)
          idle.resolve()
        },
        whenIdle: () => idle.promise
      }
    })
    const settled = await settleAcpPermissionTransition(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settleAcpPermissionTransition only accesses the permission, lane, and turn fields populated above.
      session as unknown as AcpStructuredSession,
      { sessionId: 'session-1', fence: 1, mode: 'full-access' },
      500,
      hooks
    )
    expect(settled).toBe(false)
    // Only the initial busy attempt for full-access ran; the post-idle retry never overwrote 'ask'.
    expect(fake.writes).toEqual(['session'])
    expect(acpRunningPermission(fake.session)).toBe('ask')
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

  it('settles an adopted session enforced below the wanted mode with no write, stop or acquisition', async () => {
    const fake = makeFakeSession('ask')
    setAcpAdoptedEnforcedMode(fake.session, 'ask')
    fake.session.permission = 'full-access'
    const withTurns = Object.assign(fake.session, { turns: { running: false } })
    // Stored full-access on a session its agent enforces at ask: nothing to write or restart.
    expect(acpPermissionModeSettled(fake.session, 'full-access')).toBe(true)
    expect(acpPermissionModeSettled(fake.session, 'accept-edits')).toBe(true)
    expect(acpPermissionModeRequiresAcquisition(withTurns, 'full-access')).toBe(false)
    const interrupt = vi.fn()
    const ready = Object.assign(fake.session, {
      fence: 1,
      ended: false,
      closeRequested: false,
      lane: { openTurnId: null, whenTurnLeaves: () => Promise.resolve() },
      turns: {
        running: false,
        holdsSteers: false,
        interruptForPermissionTransition: interrupt,
        whenIdle: () => Promise.resolve()
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settleAcpPermissionTransition only reads the permission, lane, fence and turn fields populated above.
    const session = ready as unknown as AcpStructuredSession
    const settled = await settleAcpPermissionTransition(
      session,
      {
        sessionId: 'session-1',
        fence: 1,
        mode: 'full-access'
      },
      500
    )
    expect(settled).toBe(true)
    expect(fake.writes).toEqual([])
    expect(interrupt).not.toHaveBeenCalled()
  })

  it('still requires acquisition to tighten an adopted session below its enforced mode', async () => {
    const fake = makeFakeSession('session')
    setAcpAdoptedEnforcedMode(fake.session, 'full-access')
    expect(acpPermissionModeSettled(fake.session, 'full-access')).toBe(true)
    expect(acpPermissionModeSettled(fake.session, 'ask')).toBe(false)
    const withTurns = Object.assign(fake.session, { turns: { running: false } })
    expect(acpPermissionModeRequiresAcquisition(withTurns, 'ask')).toBe(true)
  })

  it('clears an adopted ceiling once the agent confirms a mode write', async () => {
    const fake = makeFakeSession('ask')
    fake.setBusy(false)
    setAcpAdoptedEnforcedMode(fake.session, 'ask')
    await applyAcpPermissionModeWithDeferral(fake.session, 'accept-edits', { timeoutMs: 5_000 })
    expect(fake.writes).toEqual(['workspace_session'])
    expect(acpRunningPermission(fake.session)).toBe('accept-edits')
    expect(acpAdoptedEnforcedMode(fake.session)).toBeUndefined()
  })
})

describe('Hermes mid-turn reopen end-to-end through AcpStructuredSessionAdapter', () => {
  const adoptedRefusal =
    'session.mutate refused for profile=default: invalid_params: only an ACP session has an editor edit approval policy'
  const disposals: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const dispose of disposals.splice(0)) {
      await dispose()
    }
  })

  async function openReopenedHermes(
    initialNativeMode: string,
    wantedMode: 'ask' | 'full-access',
    { adopted = false }: { adopted?: boolean } = {}
  ) {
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
        if (reopened && adopted) {
          order.push(`refused:${value}`)
          target.fail(request, -32603, adoptedRefusal)
          return
        }
        if (busy) {
          if (reopened) {
            order.push(`busy:${value}`)
          }
          target.fail(request, -32603, BUSY)
          return
        }
        if (reopened) {
          order.push(`applied:${value}`)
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
            ...(adopted ? { adopted: true as const } : {}),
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
    expect(chat.order.length).toBeGreaterThanOrEqual(1)
    expect(chat.order.every((entry) => entry === 'busy:ask')).toBe(true)

    // While Hermes is STILL busy, sending a prompt rejects cleanly BEFORE session/prompt
    // without killing or restarting the live session.
    const blocked = chat.rig.send('Too early.', undefined, { fence: chat.fence })
    expect(await blocked.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(blocked.id)).toMatchObject({ dispatchState: 'rejected' })
    })
    expect(chat.spawns()).toBe(2)
    expect(chat.order).not.toContain('prompt')
    expect(chat.order.every((entry) => entry === 'busy:ask')).toBe(true)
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
    const appliedIndex = chat.order.indexOf('applied:ask')
    const promptIndex = chat.order.indexOf('prompt')
    expect(appliedIndex).toBeGreaterThanOrEqual(0)
    expect(promptIndex).toBeGreaterThan(appliedIndex)
    expect(chat.adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('ask')
    expect(chat.adapter.permissionModeRequiresAcquisition(HOST_TEST_SESSION, 'ask')).toBe(false)
  })

  it('keeps an adopted Hermes enforced mode on reopen: one prompt delivered once with no write or restart', async () => {
    const chat = await openReopenedHermes('ask', 'full-access', { adopted: true })
    expect(chat.spawns()).toBe(2)
    expect(chat.adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('ask')
    expect(chat.adapter.permissionModeRequiresAcquisition(HOST_TEST_SESSION, 'full-access')).toBe(
      false
    )
    expect(chat.order).toEqual([])

    chat.setBusy(false)
    const send = chat.rig.send('Carry on.', undefined, { fence: chat.fence })
    expect(await send.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(send.id)).toMatchObject({ dispatchState: 'accepted' })
    })
    expect(chat.spawns()).toBe(2)
    expect(chat.order).toEqual(['prompt'])
    expect(chat.adapter.runningPermissionMode(HOST_TEST_SESSION)).toBe('ask')
  })
})
