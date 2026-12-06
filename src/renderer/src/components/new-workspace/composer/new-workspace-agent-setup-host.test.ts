import { describe, expect, it } from 'vitest'
import { WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { NewTabAgentMenuModel } from '@/components/agent/launch-menu/new-tab-agent-menu-model'
import {
  createQuickAgentPick,
  newWorkspaceAgentSetupHost,
  quickAgentDraftScopeKey,
  quickAgentSurfaceScopeKey,
  resolveQuickAgentPick
} from './new-workspace-agent-setup-host'

const settledModel = (
  executionHostId: string,
  extra?: { repoId?: string; pairingRevision?: number; runtimeId?: string | null }
): NewTabAgentMenuModel => ({
  state: 'settled',
  rows: [],
  detection: {
    detectedIds: ['claude'],
    isLoading: false,
    isRefreshing: false,
    detectionFailed: false,
    needsServerUpdate: false,
    refresh: async () => []
  },
  pickerContext: {
    workspace: { kind: 'git-worktree', repoId: extra?.repoId ?? 'repo-1', executionHostId },
    executionHostId,
    pairingRevision: extra?.pairingRevision,
    runtimeId: extra?.runtimeId ?? null,
    settings: null,
    key: executionHostId
  }
})

describe('newWorkspaceAgentSetupHost', () => {
  it('allows local hosts regardless of capabilities or folder-group target', () => {
    expect(newWorkspaceAgentSetupHost('local', null, false)).toBe(true)
    expect(newWorkspaceAgentSetupHost('local', [], true)).toBe(true)
  })

  it('allows paired runtime hosts only for repo targets advertising worktree create agent options', () => {
    expect(
      newWorkspaceAgentSetupHost('runtime:env-1', [
        WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
      ])
    ).toBe(true)
    expect(
      newWorkspaceAgentSetupHost('runtime:wsl:ubuntu', [
        WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
      ])
    ).toBe(true)
    // Pre-v1 paired hosts with only agent.launch.v2 must stay agent-only to keep host-planned launches.
    expect(newWorkspaceAgentSetupHost('runtime:env-1', [AGENT_LAUNCH_RUNTIME_CAPABILITY])).toBe(
      false
    )
    expect(newWorkspaceAgentSetupHost('runtime:env-1', null)).toBe(false)
    expect(
      newWorkspaceAgentSetupHost(
        'runtime:env-1',
        [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY],
        true
      )
    ).toBe(false)
  })

  it('rejects unresolved-owner sentinels, SSH hosts, and missing host ids', () => {
    expect(
      newWorkspaceAgentSetupHost('runtime:unresolved-owner', [
        WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY
      ])
    ).toBe(false)
    expect(
      newWorkspaceAgentSetupHost('ssh:conn-1', [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY])
    ).toBe(false)
    expect(
      newWorkspaceAgentSetupHost(undefined, [WORKTREE_CREATE_AGENT_OPTIONS_RUNTIME_CAPABILITY])
    ).toBe(false)
  })
})

describe('resolveQuickAgentPick', () => {
  const draft = {
    agent: 'claude' as const,
    surface: 'terminal' as const,
    choices: { model: 'claude-sonnet-5-5', options: { effort: 'low' } }
  }
  const scopesOf = (
    executionHostId: string,
    extra?: { repoId?: string; pairingRevision?: number; runtimeId?: string | null }
  ) => {
    const model = settledModel(executionHostId, extra)
    return {
      draftScope: quickAgentDraftScopeKey(model),
      surfaceScope: quickAgentSurfaceScopeKey(model)
    }
  }

  it('preserves explicit surface on same-host project switch and keeps draft+surface on same-runtime reconnect', () => {
    const localRepoA = scopesOf('local', { repoId: 'repo-a' })
    const localRepoB = scopesOf('local', { repoId: 'repo-b' })
    const localPick = createQuickAgentPick(
      'claude',
      'terminal',
      draft,
      undefined,
      'local:repo-a',
      localRepoA.draftScope,
      localRepoA.surfaceScope
    )
    expect(
      resolveQuickAgentPick(
        localPick,
        'claude',
        'local:repo-b',
        localRepoB.draftScope,
        localRepoB.surfaceScope
      )
    ).toEqual({ surface: 'terminal' })

    const paired = scopesOf('runtime:env-a', {
      repoId: 'repo-1',
      pairingRevision: 1,
      runtimeId: 'rt-a'
    })
    const pairedPick = createQuickAgentPick(
      'claude',
      'terminal',
      draft,
      undefined,
      'env-a:contact-1',
      paired.draftScope,
      paired.surfaceScope
    )
    expect(
      resolveQuickAgentPick(
        pairedPick,
        'claude',
        'env-a:contact-2',
        paired.draftScope,
        paired.surfaceScope
      )
    ).toEqual({ draft, entry: undefined, surface: 'terminal' })

    // If setup becomes disabled (e.g. capability lost), draft/entry are withheld.
    expect(
      resolveQuickAgentPick(
        pairedPick,
        'claude',
        'env-a:contact-2',
        paired.draftScope,
        paired.surfaceScope,
        true
      )
    ).toEqual({ surface: 'terminal' })
  })

  it('drops draft and explicit surface when switching hosts, re-pairing a runtime, or repairing the agent', () => {
    const scopeA = scopesOf('runtime:env-a', { pairingRevision: 1, runtimeId: 'rt-a' })
    const scopeB = scopesOf('runtime:env-b', { pairingRevision: 1, runtimeId: 'rt-b' })
    const scopeARepaired = scopesOf('runtime:env-a', { pairingRevision: 2, runtimeId: 'rt-a2' })
    const pick = createQuickAgentPick(
      'claude',
      'terminal',
      draft,
      undefined,
      'env-a:repo-1',
      scopeA.draftScope,
      scopeA.surfaceScope
    )
    expect(
      resolveQuickAgentPick(pick, 'claude', 'env-b:repo-1', scopeB.draftScope, scopeB.surfaceScope)
    ).toEqual({})
    expect(
      resolveQuickAgentPick(
        pick,
        'claude',
        'env-a:repo-1:repaired',
        scopeARepaired.draftScope,
        scopeARepaired.surfaceScope
      )
    ).toEqual({})
    expect(
      resolveQuickAgentPick(pick, 'codex', 'env-a:repo-1', scopeA.draftScope, scopeA.surfaceScope)
    ).toEqual({})
  })
})
