import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AgentLaunchSettingsMutation } from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import type { AgentLaunchSettingsOwner } from '../../agent-launch-settings/agent-launch-settings-transport'

const {
  storeListeners,
  launchListeners,
  agySignInListeners,
  agyObserveCalls,
  stateHolder,
  agyVersionHolder
} = vi.hoisted(() => {
  const observeCalls: { target: unknown; released: boolean }[] = []
  const holder: { settings: Partial<GlobalSettings> } = { settings: {} }
  return {
    storeListeners: new Set<(state: { settings: Partial<GlobalSettings> }) => void>(),
    launchListeners: new Set<
      (owner: AgentLaunchSettingsOwner, mutation?: AgentLaunchSettingsMutation) => void
    >(),
    agySignInListeners: new Set<() => void>(),
    agyObserveCalls: observeCalls,
    stateHolder: holder,
    agyVersionHolder: { version: 0 }
  }
})

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => stateHolder,
    subscribe: (listener: (state: { settings: Partial<GlobalSettings> }) => void) => {
      storeListeners.add(listener)
      return () => storeListeners.delete(listener)
    }
  }
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeHostStatusEntry: () => undefined
}))
vi.mock('../../hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: () => () => {}
}))
vi.mock('../../hosts/capabilities/local-runtime-capabilities', () => ({
  readLocalRuntimeCapabilitiesOrUnknown: () => null,
  subscribeLocalRuntimeCapabilitiesKnown: () => () => {}
}))
vi.mock('../agent-catalogs/host-structured-agents', () => ({
  readHostStructuredAgentsForRuntime: () => undefined,
  subscribeHostStructuredAgents: () => () => {}
}))
vi.mock('../../rpc/environment-revisions/runtime-environment-revision', () => ({
  runtimeEnvironmentContinuityStamp: () => 'rev-1'
}))
vi.mock('../../agent-launch-settings/agent-launch-settings-transport', () => ({
  subscribeHostAgentLaunchSettings: (
    listener: (owner: AgentLaunchSettingsOwner, mutation?: AgentLaunchSettingsMutation) => void
  ) => {
    launchListeners.add(listener)
    return () => launchListeners.delete(listener)
  }
}))
vi.mock('../../provider-accounts/sign-in/antigravity-chat-sign-in-status', () => ({
  observeAntigravityChatSignIn: (target: unknown) => {
    const entry = { target, released: false }
    agyObserveCalls.push(entry)
    return () => {
      entry.released = true
    }
  },
  readAntigravityChatCatalogVersion: () => agyVersionHolder.version,
  subscribeAntigravityChatSignIns: (listener: () => void) => {
    agySignInListeners.add(listener)
    return () => agySignInListeners.delete(listener)
  }
}))

import { modelMenuRequestContext, subscribeModelMenuInvalidation } from './model-menu-invalidation'

const LOCAL = { kind: 'local' } as const
const REMOTE = { kind: 'environment', environmentId: 'env-1' } as const

function updateSettings(next: Partial<GlobalSettings>) {
  stateHolder.settings = next
  for (const listener of storeListeners) {
    listener(stateHolder)
  }
}

describe('model-menu-invalidation', () => {
  beforeEach(() => {
    storeListeners.clear()
    launchListeners.clear()
    agySignInListeners.clear()
    agyObserveCalls.length = 0
    stateHolder.settings = {}
    agyVersionHolder.version = 0
  })

  it('scopes modelMenuRequestContext per canonical agent without leaking unrelated account changes', () => {
    const claudeBefore = modelMenuRequestContext(LOCAL, 'claude')
    const codexBefore = modelMenuRequestContext(LOCAL, 'codex')
    const agyBefore = modelMenuRequestContext(LOCAL, 'antigravity')

    updateSettings({ activeClaudeManagedAccountId: 'acct-2' })
    expect(modelMenuRequestContext(LOCAL, 'claude')).not.toBe(claudeBefore)
    expect(modelMenuRequestContext(LOCAL, 'codex')).toBe(codexBefore)
    expect(modelMenuRequestContext(LOCAL, 'antigravity')).toBe(agyBefore)

    updateSettings({
      activeClaudeManagedAccountId: 'acct-2',
      antigravityChatAuth: { method: 'oauth-personal' }
    })
    expect(modelMenuRequestContext(LOCAL, 'antigravity')).not.toBe(agyBefore)
    expect(modelMenuRequestContext(LOCAL, 'codex')).toBe(codexBefore)

    // Host-wide shell policy invalidates all local agent contexts.
    const codexPreShell = modelMenuRequestContext(LOCAL, 'codex')
    const agyPreShell = modelMenuRequestContext(LOCAL, 'antigravity')
    updateSettings({
      activeClaudeManagedAccountId: 'acct-2',
      antigravityChatAuth: { method: 'oauth-personal' },
      httpProxyUrl: 'http://proxy.internal:8080'
    })
    expect(modelMenuRequestContext(LOCAL, 'codex')).not.toBe(codexPreShell)
    expect(modelMenuRequestContext(LOCAL, 'antigravity')).not.toBe(agyPreShell)
  })

  it('observes remote Antigravity sign-in and paired launch mutations with canonical agent scoping', () => {
    const events: (readonly string[] | 'all')[] = []
    const stop = subscribeModelMenuInvalidation(REMOTE, (agents) => {
      events.push(agents ? [...agents].sort() : 'all')
    })

    expect(agyObserveCalls).toEqual([{ target: REMOTE, released: false }])

    // Remote Antigravity sign-in bumps catalogVersion -> scoped to antigravity only.
    agyVersionHolder.version = 1
    agySignInListeners.forEach((listener) => listener())

    // Remote paired launch mutation on claude-agent-teams -> canonical claude.
    launchListeners.forEach((listener) =>
      listener(
        { environmentId: 'env-1' },
        { type: 'command', agent: 'claude-agent-teams', value: '/usr/local/bin/claude' }
      )
    )
    // Different remote host is ignored.
    launchListeners.forEach((listener) =>
      listener(
        { environmentId: 'env-other' },
        { type: 'command', agent: 'codex', value: '/usr/local/bin/codex' }
      )
    )

    expect(events).toEqual([['antigravity'], ['claude']])
    stop()
    expect(agyObserveCalls[0].released).toBe(true)
  })

  it('skips observing Antigravity sign-in when subscribed for an unrelated agent', () => {
    const stop = subscribeModelMenuInvalidation(REMOTE, () => {}, 'codex')
    expect(agyObserveCalls).toHaveLength(0)
    stop()
  })
})
