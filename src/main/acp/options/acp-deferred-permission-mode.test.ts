import { afterEach, describe, expect, it, vi } from 'vitest'
import { GROK_LAUNCH_SPEC } from '../../agent-acp/acp-launch-registry'
import { HERMES_LAUNCH_SPEC } from '../../hermes/hermes-acp-launch-spec'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import {
  acpLaunchPermission,
  acpNonSelectorModeTakesLive
} from '../launch/acp-launch-permission-modes'
import { AcpAgentError } from '../transport/acp-errors'
import {
  acpPermissionModeRequiresAcquisition,
  applyAcpPermissionModeWithDeferral
} from './acp-deferred-permission-mode'
import {
  acpModeTakesLive,
  acpRunningPermission,
  type LivePermissionSession
} from './acp-live-permission-mode'
import { settleAcpPermissionTransition } from '../turns/acp-structured-stop'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { AcpStructuredOptions } from './acp-structured-options'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'

const BUSY = 'Mode changes apply when the session is idle; try again after this turn.'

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

  it('keeps a shared Antigravity session launched in Ask from taking Full access live', async () => {
    const fake = sharedAntigravitySession(false)
    expect(acpRunningPermission(fake.session)).toBe('ask')
    expect(acpModeTakesLive(fake.session, 'full-access')).toBe(false)
    await applyAcpPermissionModeWithDeferral(fake.session, 'full-access', { timeoutMs: 5000 })
    expect(fake.writes).toEqual([])
    expect(acpRunningPermission(fake.session)).toBe('ask')
    expect(fake.session.permission).toBe('ask')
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
        holdsSteers: () => false,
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

  it('refuses live permission transitions out of own on sessionAutoPermission specs while keeping own->own and other agents live', async () => {
    const grokOwn = {
      spec: GROK_LAUNCH_SPEC,
      launchArgsGrantFullAccess: false,
      permission: 'own' as const,
      options: new AcpStructuredOptions(GROK_LAUNCH_SPEC.dialect)
    }
    expect(acpNonSelectorModeTakesLive(grokOwn, 'ask')).toBe(false)
    expect(acpNonSelectorModeTakesLive(grokOwn, 'full-access')).toBe(false)
    expect(acpNonSelectorModeTakesLive(grokOwn, 'auto')).toBe(false)
    expect(acpNonSelectorModeTakesLive(grokOwn, 'own')).toBe(true)
    expect(acpNonSelectorModeTakesLive({ ...grokOwn, permission: 'ask' }, 'own')).toBe(false)
    expect(acpNonSelectorModeTakesLive({ ...grokOwn, permission: 'ask' }, 'full-access')).toBe(true)

    const plainNonSelector = {
      spec: { fullAccessEnv: undefined },
      launchArgsGrantFullAccess: false,
      permission: 'own' as const
    }
    expect(acpNonSelectorModeTakesLive(plainNonSelector, 'ask')).toBe(true)

    const liveGrokOwn = {
      ...grokOwn,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: non-selector permission checks read only kept and turns.running.
      connection: { kept: null } as unknown as LivePermissionSession['connection'],
      permissionModes: undefined,
      turns: { running: false }
    }
    await applyAcpPermissionModeWithDeferral(liveGrokOwn, 'full-access', { timeoutMs: 5_000 })
    await applyAcpPermissionModeWithDeferral(liveGrokOwn, 'ask', { timeoutMs: 5_000 })
    expect(liveGrokOwn.permission).toBe('own')
    expect(acpPermissionModeRequiresAcquisition(liveGrokOwn, 'ask')).toBe(true)
    expect(acpPermissionModeRequiresAcquisition(liveGrokOwn, 'own')).toBe(false)
  })
})
