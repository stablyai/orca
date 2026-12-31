import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import type * as RuntimeHostStatus from '#shared/remote-runtime/host-status/runtime-host-status'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  menuObservationSettings,
  menuObservationSelection
} from '@/components/agent/launch-menu/menu-observation-settings'
import type { AppState } from '@/store/types'
import { readAnsweredAgentLaunchPreferencesForWorkspace } from './use-host-agent-launch-preferences'
import { resolveAgentMenuSelection } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import { emitRuntimeClientWindowEvent } from '@/app-shell/ipc-events/runtime-events/runtime-client-window-events'
import * as preferenceResource from './host-agent-launch-preferences-resource'
import { createAgentPickerInventorySource } from '@/components/agent/agent-picker-inventory-source'
import { agentPickerEntriesFromRows } from '#shared/agent-launch/picker/agent-launch-picker'
import {
  forgetHostAgentLaunchReads,
  readHostAgentLaunchDefaults,
  readHostAgentLaunchSettingsOnly
} from './agent-launch-settings-transport'
import {
  acquire,
  cachedHostSurfacePreference,
  refreshHostAgentLaunchPreferences,
  resource,
  snapshotKey
} from './host-agent-launch-preferences-resource'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/lib/provider-accounts/restart-typing-hold', () => ({ announceHeldTerminal: vi.fn() }))
vi.mock('@/components/automations/events/automations-changed-window-event', () => ({
  emitAutomationsChangedWindowEvent: vi.fn()
}))
vi.mock('@/components/right-sidebar/source-control/sync/git-status-push-signal-refresh', () => ({
  refreshPairedHostGitStatus: vi.fn()
}))
vi.mock('@/runtime/workspace-cleanup/workspace-cleanup-run-finished-window-event', () => ({
  emitWorkspaceCleanupRunFinishedWindowEvent: vi.fn()
}))
vi.mock('@/lib/peer-mail-returned-window-event', () => ({
  emitPeerMailReturnedWindowEvent: vi.fn()
}))
vi.mock('@/lib/codex-history-size-changed-window-event', () => ({
  emitCodexHistorySizeChangedWindowEvent: vi.fn()
}))
vi.mock('@/lib/mcp-servers-changed-window-event', () => ({
  emitMcpServersChangedWindowEvent: vi.fn()
}))
vi.mock('@/lib/threads-changed-window-event', () => ({ emitThreadsChangedWindowEvent: vi.fn() }))
vi.mock('@/runtime/agent-orchestration/remote-agent-orchestration', () => ({
  noteRemoteAgentOrchestrationChanged: vi.fn()
}))
vi.mock('@/runtime/activity-marks/activity-mark-host-reads', () => ({
  noteRemoteActivityMarksChanged: vi.fn()
}))
vi.mock('@/runtime/web-session-tabs-sync/subscriptions/session-mirror-attention-wake', () => ({
  wakeSessionMirrorsForAgentAttention: vi.fn()
}))
vi.mock('@/app-shell/ipc-events/runtime-events/relayed-wsl-host-client-events', () => ({
  relistOnRelayHostsChanged: vi.fn()
}))
vi.mock('@/store/retained-views/app-state-view', () => ({ useAppViewExternalStore: vi.fn() }))
vi.mock('@/lib/agent-session/launch/routing/agent-launch-route-input', () => ({
  resolveAgentLaunchOwner: (_state: AppState, workspace: { executionHostId: string }) => ({
    executionHostId: workspace.executionHostId
  })
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: vi.fn(async () => true)
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeHostStatusEntry: () => null
}))
vi.mock('#shared/remote-runtime/host-status/runtime-host-status', async (importOriginal) => {
  const actual = await importOriginal<typeof RuntimeHostStatus>()
  return {
    ...actual,
    lastVerifiedRuntimeStatus: () => ({ runtimeId: 'runtime-1' }),
    isRuntimeHostContactRevoked: () => environment.revoked
  }
})
const environment = vi.hoisted(() => ({
  revision: 1,
  revoked: false,
  retire: (_ids: readonly string[]) => {},
  revise: (_ids: readonly string[]) => {}
}))
vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-revision', () => ({
  getRuntimeEnvironmentRevision: () => environment.revision,
  onRuntimeEnvironmentsRetired: (listener: typeof environment.retire) => {
    environment.retire = listener
    return () => {}
  },
  onRuntimeEnvironmentRevisionsChanged: (listener: typeof environment.revise) => {
    environment.revise = listener
    return () => {}
  }
}))

const owner = { environmentId: 'remote-1', pairingRevision: 1, runtimeId: 'runtime-1' }
const launch = {
  defaultTuiAgent: 'claude',
  disabledTuiAgents: ['codex'],
  agentCmdOverrides: {},
  agentDefaultArgs: {},
  environmentNames: {},
  permissionMode: 'own',
  autoPermissionMode: true,
  agentChoices: { defaults: {}, userArgs: {} }
} as const

beforeEach(() => {
  vi.mocked(callRuntimeRpc).mockReset()
  vi.mocked(runtimeEnvironmentSupportsCapability).mockResolvedValue(true)
  environment.revision = 1
  environment.revoked = false
})

afterEach(() => {
  vi.restoreAllMocks()
  environment.retire([owner.environmentId])
  forgetHostAgentLaunchReads(owner.environmentId)
  vi.mocked(callRuntimeRpc).mockReset()
})

describe('host agent launch defaults', () => {
  it('invalidates host preferences when the default agent changes', () => {
    const entry = resource(owner)
    const invalidation = vi.spyOn(preferenceResource, 'hostAgentAvailabilityChanged')
    expect(
      emitRuntimeClientWindowEvent(owner.environmentId, {
        type: 'settingsChanged',
        keys: ['defaultTuiAgent']
      })
    ).toBe(true)
    expect(invalidation).toHaveBeenCalledWith('remote-1')
    expect(entry.stale).toBe(true)
  })

  it('carries pending host surface through picker inventory publications', () => {
    const entries = agentPickerEntriesFromRows(
      [{ kind: 'cli', agent: 'claude', chat: true }],
      ['claude'],
      () => ({ terminal: {}, structured: {} }),
      () => 'Claude',
      null
    )
    const pending = createAgentPickerInventorySource(entries, true)
    expect(pending.getSnapshot()[0]).toMatchObject({ defaultSurfacePending: true })
    pending.publish([{ ...entries[0], defaultSurfacePending: false }])
    expect(pending.getSnapshot()[0]).toMatchObject({ defaultSurfacePending: true })
    const settled = createAgentPickerInventorySource(pending.getSnapshot(), false)
    expect(settled.getSnapshot()[0]).toMatchObject({ defaultSurfacePending: false })
  })

  it('reads startup picker settings when the main capability is refused', async () => {
    vi.mocked(runtimeEnvironmentSupportsCapability).mockResolvedValue(false)
    vi.mocked(callRuntimeRpc).mockResolvedValue({ settings: launch })
    await expect(readHostAgentLaunchSettingsOnly(owner, undefined, false)).resolves.toMatchObject({
      defaultTuiAgent: 'claude',
      disabledTuiAgents: ['codex']
    })
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
    expect(vi.mocked(callRuntimeRpc).mock.calls[0][1]).toBe('settings.get')
  })
  it('settles a direct launch when host contact is revoked', async () => {
    environment.revoked = true
    const entry = resource(owner)
    const answer = Promise.withResolvers<unknown>()
    const release = acquire(
      entry,
      () => {
        if (entry.snapshot !== null && entry.surface.state !== 'pending') {
          answer.resolve(entry.snapshot)
        }
      },
      false
    )
    try {
      await expect(answer.promise).resolves.toBe('inherited')
      expect(entry.surface).toEqual({ state: 'unavailable' })
    } finally {
      release()
    }
  })

  it('reuses settled observer reads and publishes pending on invalidation', async () => {
    vi.useFakeTimers()
    let release: (() => void) | undefined
    let releaseNext: (() => void) | undefined
    try {
      vi.mocked(callRuntimeRpc).mockResolvedValue({
        settings: { ...launch, nativeChatDefaults: null }
      })
      const entry = resource(owner)
      release = acquire(entry, () => {}, true)
      await vi.advanceTimersByTimeAsync(0)
      expect(entry.snapshot).toMatchObject({ disabledTuiAgents: ['codex'] })
      release()
      await vi.advanceTimersByTimeAsync(0)
      const calls = vi.mocked(callRuntimeRpc).mock.calls.length
      const publications: string[] = []
      releaseNext = acquire(entry, () => publications.push(entry.surface.state), true)
      await vi.advanceTimersByTimeAsync(0)
      expect(callRuntimeRpc).toHaveBeenCalledTimes(calls)
      expect(entry.surface).toEqual({ state: 'no-choice' })

      let answerMain!: (value: unknown) => void
      vi.mocked(callRuntimeRpc).mockImplementation(
        () =>
          new Promise((resolve) => {
            answerMain = resolve
          })
      )
      refreshHostAgentLaunchPreferences(owner.environmentId)
      expect(publications).toEqual(['pending'])
      await vi.advanceTimersByTimeAsync(0)
      answerMain({ settings: { ...launch, nativeChatDefaults: null } })
      await vi.advanceTimersByTimeAsync(0)
      expect(entry.surface).toEqual({ state: 'no-choice' })
    } finally {
      releaseNext?.()
      release?.()
      vi.useRealTimers()
    }
  })

  it('projects pending default and explicit surface actions from the real menu settings', () => {
    const host = { agentDefaultSurface: 'chat' as const, nativeChatProviders: {} }
    const input = {
      agent: 'claude',
      executionHostId: toRuntimeExecutionHostId(owner.environmentId),
      inventoryReady: true,
      answer: 'yes' as const,
      chatPending: false,
      plain: false
    }
    const pending = { state: 'pending' as const }
    const settings = menuObservationSettings(host, pending, true)
    expect(menuObservationSelection(input, settings, host, pending, true)).toEqual({
      ready: false,
      choice: undefined,
      cli: false,
      pendingDefaultSurface: true
    })
    expect(
      menuObservationSelection({ ...input, surface: 'chat' }, settings, host, pending, true)
    ).toMatchObject({ ready: true, choice: { route: 'structured-native-chat' } })
    const surface = { state: 'value' as const, value: host }
    expect(
      menuObservationSelection(
        input,
        menuObservationSettings(host, surface, true),
        host,
        surface,
        true
      )
    ).toMatchObject({ ready: true, choice: { route: 'structured-native-chat' } })
  })

  it('reads picker main settings without the compatibility surface RPC', async () => {
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
      if (method === 'settings.getAgentLaunch') {
        return { settings: launch }
      }
      throw new Error('picker compatibility read must not run')
    })
    await expect(readHostAgentLaunchSettingsOnly(owner, undefined, false)).resolves.toMatchObject({
      defaultTuiAgent: 'claude',
      disabledTuiAgents: ['codex']
    })
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
  })

  it('returns a main surface object in exactly one RPC', async () => {
    vi.mocked(callRuntimeRpc).mockResolvedValue({
      settings: {
        ...launch,
        nativeChatDefaults: { agentDefaultSurface: 'chat', nativeChatProviders: {} }
      }
    })
    await expect(readHostAgentLaunchDefaults(owner, undefined, false)).resolves.toMatchObject({
      surface: { state: 'value', value: { agentDefaultSurface: 'chat' } }
    })
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
  })

  it('settles an own undefined compatibility surface as unavailable', async () => {
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => ({
      settings: method === 'settings.getAgentLaunch' ? launch : { nativeChatDefaults: undefined }
    }))
    await expect(readHostAgentLaunchDefaults(owner, undefined, false)).resolves.toMatchObject({
      surface: { state: 'unavailable' }
    })
  })
  it('uses a host surface value instead of the desktop surface', () => {
    const host = { agentDefaultSurface: 'chat' as const, nativeChatProviders: {} }

    expect(
      menuObservationSettings(
        host,
        {
          state: 'value',
          value: { agentDefaultSurface: 'terminal', nativeChatProviders: {} }
        },
        true
      )
    ).toMatchObject({ agentDefaultSurface: 'terminal', nativeChatProviders: {} })
  })

  it('does not inherit the desktop surface for no-choice or unavailable hosts', () => {
    const host = { agentDefaultSurface: 'chat' as const, nativeChatProviders: {} }
    const selection = (surface: Parameters<typeof menuObservationSettings>[1]) =>
      menuObservationSettings(host, surface, true)

    expect(selection({ state: 'no-choice' })).toMatchObject({
      agentDefaultSurface: undefined,
      nativeChatProviders: undefined
    })
    expect(selection({ state: 'unavailable' })).toMatchObject({
      agentDefaultSurface: undefined,
      nativeChatProviders: undefined
    })
    expect(menuObservationSettings(host, { state: 'unavailable' }, false)).toBe(host)
  })

  it('waits for a pending default but accepts an explicit surface choice', () => {
    const pendingDefault = resolveAgentMenuSelection({
      agent: 'claude',
      settings: null,
      executionHostId: toRuntimeExecutionHostId(owner.environmentId),
      inventoryReady: true,
      answer: 'yes',
      chatPending: false,
      plain: false
    })
    const explicitChat = resolveAgentMenuSelection({
      agent: 'claude',
      surface: 'chat',
      settings: {},
      executionHostId: toRuntimeExecutionHostId(owner.environmentId),
      inventoryReady: true,
      answer: 'yes',
      chatPending: false,
      plain: false
    })
    const terminalFallback = resolveAgentMenuSelection({
      agent: 'claude',
      settings: {},
      executionHostId: toRuntimeExecutionHostId(owner.environmentId),
      inventoryReady: true,
      answer: 'yes',
      chatPending: false,
      plain: false
    })

    expect(pendingDefault).toMatchObject({ ready: false })
    expect(explicitChat).toMatchObject({ ready: true, choice: { route: 'structured-native-chat' } })
    expect(terminalFallback).toMatchObject({ ready: true, choice: { route: 'terminal-tui' } })
  })

  it('settles a compatibility failure after every launch holder releases', async () => {
    vi.useFakeTimers()
    try {
      let rejectCompatibility!: (error: Error) => void
      vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
        if (method === 'settings.getAgentLaunch') {
          return { settings: launch }
        }
        return new Promise((_resolve, reject) => {
          rejectCompatibility = reject
        })
      })
      const key = snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId)
      const entry = resource(owner)
      const release = acquire(entry, () => {}, false)
      await vi.advanceTimersByTimeAsync(0)
      expect(entry.answer).toMatchObject({ disabledTuiAgents: ['codex'] })
      expect(cachedHostSurfacePreference(owner.environmentId, key)).toEqual({ state: 'pending' })

      release()
      await vi.advanceTimersByTimeAsync(0)
      rejectCompatibility(new Error('offline'))
      await vi.advanceTimersByTimeAsync(0)
      expect(cachedHostSurfacePreference(owner.environmentId, key)).toEqual({
        state: 'unavailable'
      })

      const releaseNext = acquire(entry, () => {}, false)
      expect(entry.snapshot).toMatchObject({ disabledTuiAgents: ['codex'] })
      expect(cachedHostSurfacePreference(owner.environmentId, key)).toEqual({
        state: 'unavailable'
      })
      releaseNext()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the surface pending when an observer deadline precedes the main answer', async () => {
    vi.useFakeTimers()
    try {
      let answerMain!: (value: unknown) => void
      let answerCompatibility!: (value: unknown) => void
      vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
        return new Promise((resolve) => {
          if (method === 'settings.getAgentLaunch') {
            answerMain = resolve
          } else {
            answerCompatibility = resolve
          }
        })
      })
      const key = snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId)
      const entry = resource(owner)
      const release = acquire(entry, () => {}, true)
      await vi.advanceTimersByTimeAsync(0)
      expect(entry.snapshot).toBeNull()

      await vi.advanceTimersByTimeAsync(3_000)
      expect(entry.snapshot).toBe('inherited')
      expect(cachedHostSurfacePreference(owner.environmentId, key)).toEqual({ state: 'pending' })

      answerMain({ settings: launch })
      await vi.advanceTimersByTimeAsync(0)
      expect(entry.snapshot).toMatchObject({ disabledTuiAgents: ['codex'] })
      expect(cachedHostSurfacePreference(owner.environmentId, key)).toEqual({ state: 'pending' })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: floating workspace resolution only reads settings from this fixture.
      const state = { settings: null } as AppState
      const workspace = {
        kind: 'floating' as const,
        executionHostId: toRuntimeExecutionHostId(owner.environmentId)
      }
      expect(readAnsweredAgentLaunchPreferencesForWorkspace(state, workspace)).toBeNull()
      answerCompatibility({
        settings: {
          nativeChatDefaults: { agentDefaultSurface: 'terminal', nativeChatProviders: {} }
        }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(cachedHostSurfacePreference(owner.environmentId, key)).toEqual({
        state: 'value',
        value: { agentDefaultSurface: 'terminal', nativeChatProviders: {} }
      })
      expect(readAnsweredAgentLaunchPreferencesForWorkspace(state, workspace)).toMatchObject({
        disabledTuiAgents: ['codex'],
        nativeChatDefaults: { agentDefaultSurface: 'terminal' }
      })
      release()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps main settings at the deadline and accepts the late surface', async () => {
    vi.useFakeTimers()
    try {
      let answerCompatibility!: (value: unknown) => void
      vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
        if (method === 'settings.getAgentLaunch') {
          return { settings: launch }
        }
        return new Promise((resolve) => {
          answerCompatibility = resolve
        })
      })
      const key = snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId)
      const entry = resource(owner)
      const release = acquire(entry, () => {}, false)
      await vi.advanceTimersByTimeAsync(0)

      expect(entry.answer).toMatchObject({ disabledTuiAgents: ['codex'] })
      expect(cachedHostSurfacePreference(owner.environmentId, key)).toEqual({ state: 'pending' })

      await vi.advanceTimersByTimeAsync(3_000)
      expect(entry.answer).toMatchObject({ disabledTuiAgents: ['codex'] })
      expect(cachedHostSurfacePreference(owner.environmentId, key)).toEqual({ state: 'pending' })

      answerCompatibility({
        settings: {
          nativeChatDefaults: { agentDefaultSurface: 'terminal', nativeChatProviders: {} }
        }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(cachedHostSurfacePreference(owner.environmentId, key)).toEqual({
        state: 'value',
        value: { agentDefaultSurface: 'terminal', nativeChatProviders: {} }
      })
      release()
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves a trusted surface when the compatibility read fails', async () => {
    let failCompatibility = false
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
      if (method === 'settings.getAgentLaunch') {
        return { settings: launch }
      }
      if (failCompatibility) {
        throw new Error('offline')
      }
      return {
        settings: {
          nativeChatDefaults: { agentDefaultSurface: 'terminal', nativeChatProviders: {} }
        }
      }
    })
    const key = snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId)
    const entry = resource(owner)
    const release = acquire(entry, () => {}, false)
    for (let index = 0; index < 8; index += 1) {
      await Promise.resolve()
    }
    expect(cachedHostSurfacePreference(owner.environmentId, key)).toMatchObject({ state: 'value' })

    failCompatibility = true
    refreshHostAgentLaunchPreferences(owner.environmentId)
    for (let index = 0; index < 8; index += 1) {
      await Promise.resolve()
    }
    expect(cachedHostSurfacePreference(owner.environmentId, key)).toMatchObject({
      state: 'value',
      value: { agentDefaultSurface: 'terminal' }
    })
    release()
  })

  it('rejects a late compatibility surface after the pairing revision changes', async () => {
    vi.useFakeTimers()
    let releaseNext: (() => void) | undefined
    let release: (() => void) | undefined
    try {
      let answerCompatibility!: (value: unknown) => void
      vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
        if (method === 'settings.getAgentLaunch') {
          return {
            settings: environment.revision === 1 ? launch : { ...launch, nativeChatDefaults: null }
          }
        }
        return new Promise((resolve) => {
          answerCompatibility = resolve
        })
      })
      const entry = resource(owner)
      release = acquire(entry, () => {}, false)
      await vi.advanceTimersByTimeAsync(0)
      expect(entry.answer).toMatchObject({ disabledTuiAgents: ['codex'] })
      expect(cachedHostSurfacePreference(owner.environmentId, entry.key)).toEqual({
        state: 'pending'
      })

      environment.revise(['remote-1'])
      expect(
        cachedHostSurfacePreference(
          owner.environmentId,
          snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId)
        )
      ).toBeNull()

      environment.revision = 2
      const nextOwner = { ...owner, pairingRevision: 2 }
      const next = resource(nextOwner)
      releaseNext = acquire(next, () => {}, false)
      await vi.advanceTimersByTimeAsync(0)
      expect(cachedHostSurfacePreference(nextOwner.environmentId, next.key)).toEqual({
        state: 'no-choice'
      })

      answerCompatibility({
        settings: {
          nativeChatDefaults: { agentDefaultSurface: 'terminal', nativeChatProviders: {} }
        }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(
        cachedHostSurfacePreference(
          owner.environmentId,
          snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId)
        )
      ).toBeNull()
      expect(cachedHostSurfacePreference(nextOwner.environmentId, next.key)).toEqual({
        state: 'no-choice'
      })
      expect(next.snapshot).toMatchObject({
        disabledTuiAgents: ['codex'],
        nativeChatDefaults: null
      })
    } finally {
      releaseNext?.()
      release?.()
      vi.useRealTimers()
    }
  })

  it('lets explicit null clear a trusted surface', async () => {
    let explicitNull = false
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
      if (method === 'settings.getAgentLaunch') {
        return {
          settings: explicitNull
            ? { ...launch, nativeChatDefaults: null }
            : {
                ...launch,
                nativeChatDefaults: { agentDefaultSurface: 'terminal', nativeChatProviders: {} }
              }
        }
      }
      throw new Error('no compatibility read expected')
    })
    const key = snapshotKey(owner.environmentId, owner.pairingRevision, owner.runtimeId)
    const entry = resource(owner)
    const release = acquire(entry, () => {}, false)
    for (let index = 0; index < 8; index += 1) {
      await Promise.resolve()
    }
    expect(cachedHostSurfacePreference(owner.environmentId, key)).toMatchObject({ state: 'value' })

    explicitNull = true
    refreshHostAgentLaunchPreferences(owner.environmentId)
    for (let index = 0; index < 8; index += 1) {
      await Promise.resolve()
    }
    expect(cachedHostSurfacePreference(owner.environmentId, key)).toEqual({ state: 'no-choice' })
    expect(entry.answer).toMatchObject({ disabledTuiAgents: ['codex'], nativeChatDefaults: null })
    release()
  })

  it('returns explicit null without a compatibility read', async () => {
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
      if (method === 'settings.getAgentLaunch') {
        return { settings: { ...launch, nativeChatDefaults: null } }
      }
      throw new Error('compatibility read must not run')
    })

    const result = await readHostAgentLaunchDefaults(owner, new AbortController().signal, false)

    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      settings: { disabledTuiAgents: ['codex'], nativeChatDefaults: null },
      surface: { state: 'no-choice' }
    })
  })

  it('publishes main settings before a slow compatibility answer', async () => {
    let answerCompatibility!: (value: unknown) => void
    const progress: { disabledTuiAgents: readonly string[]; surface: string }[] = []
    let progressAtCompatibility: typeof progress = []
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
      if (method === 'settings.getAgentLaunch') {
        return { settings: launch }
      }
      progressAtCompatibility = [...progress]
      return new Promise((resolve) => {
        answerCompatibility = resolve
      })
    })

    const reading = readHostAgentLaunchDefaults(
      owner,
      new AbortController().signal,
      false,
      (value) => {
        progress.push({
          disabledTuiAgents: value.settings.disabledTuiAgents ?? [],
          surface: value.surface.state
        })
      }
    )
    for (let index = 0; index < 6; index += 1) {
      await Promise.resolve()
    }

    expect(progress).toEqual([{ disabledTuiAgents: ['codex'], surface: 'pending' }])
    expect(progressAtCompatibility).toEqual([{ disabledTuiAgents: ['codex'], surface: 'pending' }])
    answerCompatibility({
      settings: {
        nativeChatDefaults: { agentDefaultSurface: 'terminal', nativeChatProviders: {} }
      }
    })

    await expect(reading).resolves.toMatchObject({
      settings: {
        disabledTuiAgents: ['codex'],
        nativeChatDefaults: { agentDefaultSurface: 'terminal' }
      },
      surface: {
        state: 'value',
        value: { agentDefaultSurface: 'terminal', nativeChatProviders: {} }
      }
    })
    expect(progress).toEqual([{ disabledTuiAgents: ['codex'], surface: 'pending' }])
    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
  })

  it('does not turn a compatibility transport failure into null', async () => {
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
      if (method === 'settings.getAgentLaunch') {
        return { settings: launch }
      }
      throw new Error('offline')
    })

    await expect(
      readHostAgentLaunchDefaults(owner, new AbortController().signal, false)
    ).rejects.toThrow('offline')
  })

  it('does not turn a main transport failure into an older-host fallback', async () => {
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
      if (method === 'settings.getAgentLaunch') {
        throw new Error('main offline')
      }
      return { settings: launch }
    })

    await expect(readHostAgentLaunchDefaults(owner, undefined, false)).rejects.toThrow(
      'main offline'
    )
  })

  it('returns unavailable for a successful compatibility reply without the key', async () => {
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
      return { settings: method === 'settings.getAgentLaunch' ? launch : {} }
    })

    const result = await readHostAgentLaunchDefaults(owner, undefined, false)

    expect(result).toMatchObject({
      settings: { disabledTuiAgents: ['codex'] },
      structuredKnown: false,
      surface: { state: 'unavailable' }
    })
    expect(result?.settings).not.toHaveProperty('nativeChatDefaults')
    expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
  })

  it('preserves an explicit no-choice compatibility answer', async () => {
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
      return {
        settings: method === 'settings.getAgentLaunch' ? launch : { nativeChatDefaults: null }
      }
    })

    await expect(readHostAgentLaunchDefaults(owner, undefined, false)).resolves.toMatchObject({
      settings: { disabledTuiAgents: ['codex'], nativeChatDefaults: null },
      surface: { state: 'no-choice' }
    })
  })

  it('returns unavailable for an own undefined main key without a compatibility read', async () => {
    vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
      if (method === 'settings.getAgentLaunch') {
        return { settings: { ...launch, nativeChatDefaults: undefined } }
      }
      throw new Error('compatibility read must not run')
    })

    await expect(readHostAgentLaunchDefaults(owner, undefined, false)).resolves.toMatchObject({
      settings: { disabledTuiAgents: ['codex'] },
      surface: { state: 'unavailable' }
    })
    expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
  })

  it.each([
    { settings: { ...launch, nativeChatDefaults: null }, surface: { state: 'no-choice' } },
    { settings: launch, surface: { state: 'unavailable' } }
  ])(
    'retains the capability-refusal startup fallback: $surface.state',
    async ({ settings, surface }) => {
      vi.mocked(runtimeEnvironmentSupportsCapability).mockResolvedValue(false)
      vi.mocked(callRuntimeRpc).mockImplementation(async (_route, method) => {
        if (method === 'settings.get') {
          return { settings }
        }
        throw new Error('main read must not run')
      })

      const result = await readHostAgentLaunchDefaults(owner, undefined, false)

      expect(result).toMatchObject({
        settings: { disabledTuiAgents: ['codex'] },
        structuredKnown: true,
        surface
      })
      if (surface.state === 'no-choice') {
        expect(result?.settings).toHaveProperty('nativeChatDefaults', null)
      }
    }
  )
})
