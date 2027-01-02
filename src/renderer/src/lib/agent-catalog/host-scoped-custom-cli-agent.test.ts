import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomAcpAgentConfig } from '#shared/acp/custom-acp-agents'
import type { CustomCliAgentConfig } from '#shared/agent-launch/custom-cli-agents'
import { AGENT_LAUNCH_SETTINGS_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  UNRESOLVED_OWNER_HOST_ID
} from '#shared/execution-host/execution-host'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { emitRuntimeClientWindowEvent } from '@/app-shell/ipc-events/runtime-events/runtime-client-window-events'
import {
  forgetHostAgentLaunchPreferences,
  hostAgentAvailabilityChanged,
  hostCustomCliCatalogVersion,
  readHostCustomCliAgents,
  subscribeHostCustomCliCatalog,
  warmHostAgentLaunchPreferences
} from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import {
  ensureAgentLaunchPreferences,
  readAnsweredAgentLaunchPreferencesForWorkspace
} from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import {
  forgetHostStructuredAgents,
  loadHostStructuredAgents
} from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store/index'
import { getAgentLabel, hasHostCustomAgent, resolveHostCustomAgentIcon } from './agent-catalog'

const { callRuntimeRpcMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn<(...args: unknown[]) => Promise<unknown>>()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

const PAIRED_ENV_ID = 'env-paired-cli-test'
const PAIRED_HOST_ID = toRuntimeExecutionHostId(PAIRED_ENV_ID)
const SHARED_ACP_ID = 'custom-acp-shared-bot'
const CAPS = [STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY]

function setPairedRuntimeId(runtimeId: string): void {
  const next = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
  next.set(PAIRED_ENV_ID, {
    status: {
      runtimeId,
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    },
    checkedAt: 1
  })
  useAppStore.setState({ runtimeStatusByEnvironmentId: next })
}

describe('host-scoped custom CLI agent labels and icons (STA-44350)', () => {
  const originalSettings = useAppStore.getState().settings
  const originalStatuses = useAppStore.getState().runtimeStatusByEnvironmentId

  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
    forgetHostStructuredAgents([LOCAL_EXECUTION_HOST_ID, PAIRED_HOST_ID])
    forgetHostAgentLaunchPreferences([PAIRED_ENV_ID])
  })

  afterEach(() => {
    forgetHostStructuredAgents([LOCAL_EXECUTION_HOST_ID, PAIRED_HOST_ID])
    forgetHostAgentLaunchPreferences([PAIRED_ENV_ID])
    replaceRuntimeEnvironmentRevisions([])
    useAppStore.setState({
      settings: originalSettings,
      runtimeStatusByEnvironmentId: originalStatuses
    })
  })

  it('resolves custom CLI agent labels and icons on paired runtime and direct ssh hosts without cross-host leaks', async () => {
    const customCliId = 'team-runner'
    const localOnlyCliId = 'local-only-runner'
    const desktopCli: CustomCliAgentConfig = {
      id: customCliId,
      name: 'Desktop Build Helper',
      command: 'team-runner',
      args: [],
      iconUrl: 'https://desktop.example/build-helper.png'
    }
    const localOnlyCli: CustomCliAgentConfig = {
      id: localOnlyCliId,
      name: 'Local Only Helper',
      command: 'local-only-runner',
      args: [],
      iconUrl: 'https://desktop.example/local-only.png'
    }
    const desktopAcp: CustomAcpAgentConfig = {
      id: SHARED_ACP_ID,
      name: 'Desktop ACP Bot',
      command: 'local-acp',
      args: [],
      iconUrl: 'https://desktop.example/acp.png'
    }
    const pairedCli: CustomCliAgentConfig = {
      id: customCliId,
      name: 'Build Helper',
      command: 'team-runner',
      args: [],
      iconUrl: 'https://paired.example/build-helper.png',
      iconMonochrome: true
    }
    const collidingPairedCli: CustomCliAgentConfig = {
      id: SHARED_ACP_ID,
      name: 'Paired CLI Collision',
      command: 'paired-cli',
      args: [],
      iconUrl: 'https://paired.example/cli-collision.png'
    }
    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        customAcpAgents: [desktopAcp],
        customCliAgents: [desktopCli, localOnlyCli]
      })
    })
    setPairedRuntimeId('rt-1')

    let settingsReads = 0
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: unknown) => {
      if (method === 'status.get') {
        return {
          runtimeId: 'rt-1',
          capabilities: [AGENT_LAUNCH_SETTINGS_CAPABILITY],
          rendererGraphEpoch: 0,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0
        }
      }
      if (method === 'settings.getAgentLaunch' || method === 'settings.get') {
        settingsReads += 1
        return {
          settings: {
            defaultTuiAgent: null,
            disabledTuiAgents: [],
            customCliAgents: [pairedCli, collidingPairedCli]
          }
        }
      }
      return {}
    })

    // Background warm populates paired customCliAgents once and bumps catalog version for reactive views.
    const initialVersion = hostCustomCliCatalogVersion()
    let notified = 0
    const unsubscribe = subscribeHostCustomCliCatalog(() => {
      notified += 1
    })
    try {
      warmHostAgentLaunchPreferences(PAIRED_ENV_ID, 'rt-1')
      warmHostAgentLaunchPreferences(PAIRED_ENV_ID, 'rt-1')
      await vi.waitFor(() => {
        expect(hostCustomCliCatalogVersion()).toBeGreaterThan(initialVersion)
      })
      warmHostAgentLaunchPreferences(PAIRED_ENV_ID, 'rt-1')
      expect(settingsReads).toBe(1)
      expect(notified).toBe(1)
    } finally {
      unsubscribe()
    }

    // Paired runtime resolves its own custom CLI name/icon and overrides colliding local custom CLI.
    expect(getAgentLabel(customCliId, PAIRED_HOST_ID)).toBe('Build Helper')
    expect(hasHostCustomAgent(customCliId, PAIRED_HOST_ID)).toBe(true)
    expect(resolveHostCustomAgentIcon(customCliId, PAIRED_HOST_ID)).toEqual({
      url: 'https://paired.example/build-helper.png',
      monochrome: true
    })

    // Local-only custom CLI does not bleed onto a paired runtime host that lacks it.
    expect(getAgentLabel(localOnlyCliId, PAIRED_HOST_ID)).toBe('Local Only Runner')
    expect(hasHostCustomAgent(localOnlyCliId, PAIRED_HOST_ID)).toBe(false)
    expect(resolveHostCustomAgentIcon(localOnlyCliId, PAIRED_HOST_ID)).toBeNull()

    // Direct SSH resolves desktop custom CLI agents while keeping desktop custom ACP isolated.
    expect(getAgentLabel(customCliId, 'ssh:box-1')).toBe('Desktop Build Helper')
    expect(hasHostCustomAgent(customCliId, 'ssh:box-1')).toBe(true)
    expect(resolveHostCustomAgentIcon(customCliId, 'ssh:box-1')).toEqual({
      url: 'https://desktop.example/build-helper.png',
      monochrome: false
    })
    expect(getAgentLabel(SHARED_ACP_ID, 'ssh:box-1')).toBe('ACP Shared Bot')
    expect(hasHostCustomAgent(SHARED_ACP_ID, 'ssh:box-1')).toBe(false)
    expect(resolveHostCustomAgentIcon(SHARED_ACP_ID, 'ssh:box-1')).toBeNull()

    // Fail-closed for unresolved owner and invalid hosts.
    expect(getAgentLabel(customCliId, UNRESOLVED_OWNER_HOST_ID)).toBe('Team Runner')
    expect(hasHostCustomAgent(customCliId, UNRESOLVED_OWNER_HOST_ID)).toBe(false)
    expect(resolveHostCustomAgentIcon(customCliId, UNRESOLVED_OWNER_HOST_ID)).toBeNull()
    expect(getAgentLabel(customCliId, 'not-a-valid-host')).toBe('Team Runner')
    expect(hasHostCustomAgent(customCliId, 'not-a-valid-host')).toBe(false)
    expect(resolveHostCustomAgentIcon(customCliId, 'not-a-valid-host')).toBeNull()

    // Paired structured custom ACP takes precedence over a colliding paired custom CLI (no mixed label/icon).
    callRuntimeRpcMock.mockResolvedValueOnce({
      agents: [
        {
          agent: SHARED_ACP_ID,
          providerId: 'acp',
          displayName: 'Office ACP',
          capabilities: { steering: 'queue' }
        }
      ]
    })
    await loadHostStructuredAgents(PAIRED_HOST_ID, CAPS, 'rt-1', true)
    expect(getAgentLabel(SHARED_ACP_ID, PAIRED_HOST_ID)).toBe('Office ACP')
    expect(hasHostCustomAgent(SHARED_ACP_ID, PAIRED_HOST_ID)).toBe(true)
    expect(resolveHostCustomAgentIcon(SHARED_ACP_ID, PAIRED_HOST_ID)).toBeNull()

    // Paired runtime restart drops stale paired custom CLI labels/icons without leaking local definitions.
    setPairedRuntimeId('rt-2')
    expect(getAgentLabel(customCliId, PAIRED_HOST_ID)).toBe('Team Runner')
    expect(hasHostCustomAgent(customCliId, PAIRED_HOST_ID)).toBe(false)
    expect(resolveHostCustomAgentIcon(customCliId, PAIRED_HOST_ID)).toBeNull()

    // Revoked paired host contact also drops paired custom CLI labels/icons (with matching pairingRevision).
    replaceRuntimeEnvironmentRevisions([{ id: PAIRED_ENV_ID, createdAt: 1, pairingRevision: 1 }])
    const verifiedStatuses = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
    verifiedStatuses.set(PAIRED_ENV_ID, {
      status: {
        runtimeId: 'rt-1',
        rendererGraphEpoch: 0,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0
      },
      checkedAt: 1,
      snapshot: {
        environmentId: PAIRED_ENV_ID,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 1,
        status: {
          runtimeId: 'rt-1',
          rendererGraphEpoch: 0,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0
        },
        verification: 'verified',
        transport: 'ready'
      }
    })
    useAppStore.setState({ runtimeStatusByEnvironmentId: verifiedStatuses })
    await ensureAgentLaunchPreferences(useAppStore.getState(), {
      kind: 'git-worktree',
      executionHostId: PAIRED_HOST_ID
    })
    expect(getAgentLabel(customCliId, PAIRED_HOST_ID)).toBe('Build Helper')
    expect(resolveHostCustomAgentIcon(customCliId, PAIRED_HOST_ID)).toEqual({
      url: 'https://paired.example/build-helper.png',
      monochrome: true
    })
    const revokedStatuses = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
    revokedStatuses.set(PAIRED_ENV_ID, {
      status: null,
      checkedAt: 2,
      snapshot: {
        environmentId: PAIRED_ENV_ID,
        pairingRevision: 1,
        sequence: 2,
        checkedAt: 2,
        status: {
          runtimeId: 'rt-1',
          rendererGraphEpoch: 0,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0
        },
        verification: 'blocked',
        blockedReason: 'access-revoked',
        transport: 'disconnected'
      }
    })
    useAppStore.setState({ runtimeStatusByEnvironmentId: revokedStatuses })
    expect(getAgentLabel(customCliId, PAIRED_HOST_ID)).toBe('Team Runner')
    expect(hasHostCustomAgent(customCliId, PAIRED_HOST_ID)).toBe(false)
    expect(resolveHostCustomAgentIcon(customCliId, PAIRED_HOST_ID)).toBeNull()
  })

  it('restarts background warm on invalidation and fences stale runtimeIds from retained views', async () => {
    const customCliId = 'team-runner'
    setPairedRuntimeId('rt-1')
    let generation = 0
    let releaseFirstRead: (() => void) | null = null
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: unknown) => {
      if (method === 'status.get') {
        return {
          runtimeId: 'rt-1',
          capabilities: [AGENT_LAUNCH_SETTINGS_CAPABILITY],
          rendererGraphEpoch: 0,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0
        }
      }
      if (method === 'settings.getAgentLaunch' || method === 'settings.get') {
        generation += 1
        if (generation === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstRead = resolve
          })
          return {
            settings: {
              defaultTuiAgent: null,
              disabledTuiAgents: [],
              customCliAgents: [
                { id: customCliId, name: 'Stale Name', command: 'team-runner', args: [] }
              ]
            }
          }
        }
        return {
          settings: {
            defaultTuiAgent: null,
            disabledTuiAgents: [],
            customCliAgents: [
              { id: customCliId, name: 'Fresh Name', command: 'team-runner', args: [] }
            ]
          }
        }
      }
      return {}
    })

    warmHostAgentLaunchPreferences(PAIRED_ENV_ID, 'rt-1')
    await vi.waitFor(() => {
      expect(releaseFirstRead).not.toBeNull()
    })
    // Invalidation while a background warm is in flight restarts and lands the fresh answer.
    hostAgentAvailabilityChanged(PAIRED_ENV_ID)
    releaseFirstRead!()
    await vi.waitFor(() => {
      expect(getAgentLabel(customCliId, PAIRED_HOST_ID)).toBe('Fresh Name')
    })

    // A stale retained view passing an older runtimeId must not wipe live cached preferences.
    warmHostAgentLaunchPreferences(PAIRED_ENV_ID, 'rt-old')
    expect(getAgentLabel(customCliId, PAIRED_HOST_ID)).toBe('Fresh Name')

    // A frozen statuses map carrying an older runtimeId is fenced once live status advances.
    const frozenRt1Statuses = new Map(useAppStore.getState().runtimeStatusByEnvironmentId)
    setPairedRuntimeId('rt-2')
    expect(readHostCustomCliAgents(PAIRED_HOST_ID, frozenRt1Statuses)).toBeUndefined()
    expect(getAgentLabel(customCliId, PAIRED_HOST_ID, frozenRt1Statuses)).toBe('Team Runner')

    // A paired host answering with omitted customCliAgents caches an empty list (defined, not undefined).
    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: unknown) => {
      if (method === 'status.get') {
        return {
          runtimeId: 'rt-2',
          capabilities: [AGENT_LAUNCH_SETTINGS_CAPABILITY],
          rendererGraphEpoch: 0,
          graphStatus: 'ready',
          authoritativeWindowId: null,
          liveTabCount: 0,
          liveLeafCount: 0
        }
      }
      if (method === 'settings.getAgentLaunch' || method === 'settings.get') {
        return { settings: { defaultTuiAgent: null, disabledTuiAgents: [] } }
      }
      return {}
    })
    warmHostAgentLaunchPreferences(PAIRED_ENV_ID, 'rt-2')
    await vi.waitFor(() => {
      expect(readHostCustomCliAgents(PAIRED_HOST_ID)).toEqual([])
    })
  })

  it('discards an in-flight warm reply when defaultTuiAgent changes on the paired host (STA-44441)', async () => {
    const customCliId = 'team-runner'
    const pairedCli: CustomCliAgentConfig = {
      id: customCliId,
      name: 'Build Helper',
      command: 'team-runner',
      args: []
    }
    const workspace = { kind: 'git-worktree' as const, executionHostId: PAIRED_HOST_ID }
    setPairedRuntimeId('rt-1')

    const firstStarted = Promise.withResolvers<void>()
    const firstReply = Promise.withResolvers<void>()
    const secondStarted = Promise.withResolvers<void>()
    const secondReply = Promise.withResolvers<void>()
    let readCount = 0

    callRuntimeRpcMock.mockImplementation(async (_target: unknown, method: unknown) => {
      if (method === 'settings.get') {
        readCount += 1
        if (readCount === 1) {
          firstStarted.resolve()
          await firstReply.promise
          return {
            settings: {
              defaultTuiAgent: 'claude',
              disabledTuiAgents: [],
              customCliAgents: [pairedCli]
            }
          }
        }
        secondStarted.resolve()
        await secondReply.promise
        return {
          settings: {
            defaultTuiAgent: 'codex',
            disabledTuiAgents: [],
            customCliAgents: [pairedCli]
          }
        }
      }
      throw new Error(`Unexpected RPC method: ${String(method)}`)
    })

    warmHostAgentLaunchPreferences(PAIRED_ENV_ID, 'rt-1')
    await firstStarted.promise

    emitRuntimeClientWindowEvent(PAIRED_ENV_ID, {
      type: 'settingsChanged',
      keys: ['defaultTuiAgent']
    })
    firstReply.resolve()
    // Let the superseded warm reply settle before checking that it did not pollute the cache.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(
      readAnsweredAgentLaunchPreferencesForWorkspace(useAppStore.getState(), workspace)
    ).toBeNull()

    const ensured = ensureAgentLaunchPreferences(useAppStore.getState(), workspace)
    await secondStarted.promise
    secondReply.resolve()
    expect((await ensured).defaultTuiAgent).toBe('codex')
    expect(
      readAnsweredAgentLaunchPreferencesForWorkspace(useAppStore.getState(), workspace)
        ?.defaultTuiAgent
    ).toBe('codex')
    expect(getAgentLabel(customCliId, PAIRED_HOST_ID)).toBe('Build Helper')
  })
})
