import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { acceptedAgentStatuses } from '../status-ownership/accepted-agent-statuses'
import { launchConfigRegistryEntriesEqual } from './agent-status-launch-config'

const TAB_A = 'tab-a'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const PANE_A = `${TAB_A}:${LEAF_A}`
const TAB_B = 'tab-b'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const PANE_B = `${TAB_B}:${LEAF_B}`
const WORKTREE = 'wt-a'
const ROUTING_A = { tabId: TAB_A, worktreeId: WORKTREE }
const ROUTING_B = { tabId: TAB_B, worktreeId: WORKTREE }

const CLAUDE_SESSION = { key: 'session_id' as const, id: 'claude-sess-1' }
const CLAUDE_OTHER_SESSION = { key: 'session_id' as const, id: 'claude-sess-2' }
const OPENCODE_SESSION = { key: 'session_id' as const, id: 'oc-sess-1' }

const TEAMS_LAUNCH_CONFIG = {
  agentCommand: 'orca claude-teams --dangerously-skip-permissions',
  agentArgs: '--dangerously-skip-permissions',
  agentEnv: { CLAUDE_TEAMS_TEST: '1' }
}

const OPENCODE2_LAUNCH_CONFIG = {
  agentCommand: 'opencode2 --standalone --model big-model',
  agentArgs: '--model big-model',
  agentEnv: { OPENCODE_TEST: '1' }
}

beforeEach(() => {
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses(),
    agentConversationsByPaneKey: {},
    sleepingAgentSessionsByPaneKey: {},
    agentLaunchConfigByPaneKey: {},
    recentlyClosedAgentStatusTabIds: {},
    recentlyRetiredAgentStatusPaneKeys: {},
    tabsByWorktree: {
      [WORKTREE]: [
        makeTab({ id: TAB_A, worktreeId: WORKTREE }),
        makeTab({ id: TAB_B, worktreeId: WORKTREE })
      ]
    }
  })
})

describe('agent-status launch config matching across wrapper/alias agent pairs', () => {
  it('matches a claude-agent-teams launch config in setAgentStatus and keeps it for restart and sleep', () => {
    const store = useAppStore.getState()
    store.registerAgentLaunchConfig(PANE_A, TEAMS_LAUNCH_CONFIG, {
      agentType: 'claude-agent-teams',
      launchToken: 'tok-teams',
      tabId: TAB_A,
      leafId: LEAF_A
    })

    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'run team', agentType: 'claude' },
      undefined,
      { updatedAt: 2000 },
      ROUTING_A,
      { launchToken: 'tok-teams', providerSession: CLAUDE_SESSION }
    )

    const afterStatus = useAppStore.getState()
    const liveEntry = afterStatus.agentStatusByPaneKey.get(PANE_A)
    expect(liveEntry?.agentType).toBe('claude')
    expect(afterStatus.agentLaunchConfigByPaneKey[PANE_A]?.identity.agentType).toBe(
      'claude-agent-teams'
    )
    expect(afterStatus.agentLaunchConfigByPaneKey[PANE_A]?.identity.providerSession).toEqual(
      CLAUDE_SESSION
    )
    expect(afterStatus.sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig).toEqual(
      TEAMS_LAUNCH_CONFIG
    )
    expect(afterStatus.getAgentLaunchConfigForStatusEntry(liveEntry!)).toEqual(TEAMS_LAUNCH_CONFIG)

    afterStatus.captureSleepingAgentSessionsByWorktree(WORKTREE, [PANE_A])
    expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig).toEqual(
      TEAMS_LAUNCH_CONFIG
    )
  })

  it('matches a claude-agent-teams launch config in recordAgentProviderSession without dropping the registry entry', () => {
    const store = useAppStore.getState()
    store.registerAgentLaunchConfig(PANE_A, TEAMS_LAUNCH_CONFIG, {
      agentType: 'claude-agent-teams',
      launchToken: 'tok-teams',
      tabId: TAB_A,
      leafId: LEAF_A
    })

    store.recordAgentProviderSession(
      PANE_A,
      'claude',
      CLAUDE_SESSION,
      { updatedAt: 2000 },
      ROUTING_A,
      { launchToken: 'tok-teams' }
    )

    const state = useAppStore.getState()
    expect(state.sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig).toEqual(TEAMS_LAUNCH_CONFIG)
    expect(state.agentLaunchConfigByPaneKey[PANE_A]?.identity.providerSession).toEqual(
      CLAUDE_SESSION
    )
  })

  it('refreshes an existing claude sleeping record when registerAgentLaunchConfig arrives for claude-agent-teams', () => {
    const store = useAppStore.getState()
    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'run team', agentType: 'claude' },
      undefined,
      { updatedAt: 2000 },
      ROUTING_A,
      { providerSession: CLAUDE_SESSION }
    )
    expect(
      useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig
    ).toBeUndefined()

    store.registerAgentLaunchConfig(PANE_A, TEAMS_LAUNCH_CONFIG, {
      agentType: 'claude-agent-teams',
      launchToken: 'tok-teams',
      tabId: TAB_A,
      leafId: LEAF_A
    })

    expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig).toEqual(
      TEAMS_LAUNCH_CONFIG
    )
  })

  it('matches a terminalHandle-scoped claude-agent-teams registry entry in getAgentLaunchConfigForStatusEntry', () => {
    const store = useAppStore.getState()
    store.registerAgentLaunchConfig(PANE_A, TEAMS_LAUNCH_CONFIG, {
      agentType: 'claude-agent-teams',
      terminalHandle: 'term-1',
      tabId: TAB_A,
      leafId: LEAF_A
    })
    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'run team', agentType: 'claude' },
      undefined,
      { updatedAt: 2000 },
      { ...ROUTING_A, terminalHandle: 'term-1' }
    )

    const state = useAppStore.getState()
    const liveEntry = state.agentStatusByPaneKey.get(PANE_A)!
    expect(state.sleepingAgentSessionsByPaneKey[PANE_A]).toBeUndefined()
    expect(state.getAgentLaunchConfigForStatusEntry(liveEntry)).toEqual(TEAMS_LAUNCH_CONFIG)
  })

  it('matches opencode2 and opencode across registry, saved record, and retired launch attestation', () => {
    const store = useAppStore.getState()
    store.registerAgentLaunchConfig(PANE_A, OPENCODE2_LAUNCH_CONFIG, {
      agentType: 'opencode2',
      launchToken: 'tok-oc2',
      tabId: TAB_A,
      leafId: LEAF_A
    })

    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'edit', agentType: 'opencode' },
      undefined,
      { updatedAt: 2000 },
      ROUTING_A,
      { launchToken: 'tok-oc2', providerSession: OPENCODE_SESSION }
    )
    expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig).toEqual(
      OPENCODE2_LAUNCH_CONFIG
    )

    // Plugin hooks report `opencode2`, then OSC 7501 reports `opencode`; both keep the saved launch config.
    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'edit', agentType: 'opencode2' },
      undefined,
      { updatedAt: 2500 },
      ROUTING_A,
      { launchToken: 'tok-oc2', providerSession: OPENCODE_SESSION }
    )
    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'edit', agentType: 'opencode' },
      undefined,
      { updatedAt: 3000 },
      ROUTING_A,
      { providerSession: OPENCODE_SESSION }
    )
    const afterOsc = useAppStore.getState()
    const oscEntry = afterOsc.agentStatusByPaneKey.get(PANE_A)!
    expect(oscEntry.agentType).toBe('opencode')
    expect(afterOsc.getAgentLaunchConfigForStatusEntry(oscEntry)).toEqual(OPENCODE2_LAUNCH_CONFIG)

    // Once main retires the launch, a later OSC `opencode` frame must keep launchAttested=false.
    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'manual', agentType: 'opencode2' },
      undefined,
      { updatedAt: 4000 },
      ROUTING_A,
      { launchConfig: null, providerSession: OPENCODE_SESSION }
    )
    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'manual', agentType: 'opencode' },
      undefined,
      { updatedAt: 5000 },
      ROUTING_A,
      { providerSession: OPENCODE_SESSION }
    )
    const afterRetire = useAppStore.getState()
    const retiredEntry = afterRetire.agentStatusByPaneKey.get(PANE_A)!
    expect(retiredEntry.launchAttested).toBe(false)
    expect(afterRetire.getAgentLaunchConfigForStatusEntry(retiredEntry)).toBeUndefined()
  })

  it('never leaks permission flags to a different token, session, pane, or unrelated agent', () => {
    const store = useAppStore.getState()
    store.registerAgentLaunchConfig(PANE_A, TEAMS_LAUNCH_CONFIG, {
      agentType: 'claude-agent-teams',
      launchToken: 'tok-teams',
      tabId: TAB_A,
      leafId: LEAF_A
    })

    // Missing or mismatched token in the same pane cannot claim the registered config.
    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'manual claude', agentType: 'claude' },
      undefined,
      { updatedAt: 2000 },
      ROUTING_A,
      { providerSession: CLAUDE_OTHER_SESSION }
    )
    expect(
      useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig
    ).toBeUndefined()

    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'wrong token', agentType: 'claude' },
      undefined,
      { updatedAt: 2500 },
      ROUTING_A,
      { launchToken: 'tok-other', providerSession: CLAUDE_OTHER_SESSION }
    )
    expect(
      useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig
    ).toBeUndefined()

    // Unrelated agent in the same pane cannot claim it even with the same token.
    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'codex', agentType: 'codex' },
      undefined,
      { updatedAt: 3000 },
      ROUTING_A,
      { launchToken: 'tok-teams', providerSession: { key: 'session_id', id: 'codex-1' } }
    )
    expect(
      useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig
    ).toBeUndefined()

    // Another pane never inherits pane A's launch config.
    store.setAgentStatus(
      PANE_B,
      { state: 'working', prompt: 'other pane', agentType: 'claude' },
      undefined,
      { updatedAt: 3500 },
      ROUTING_B,
      { launchToken: 'tok-teams', providerSession: CLAUDE_SESSION }
    )
    expect(
      useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_B]?.launchConfig
    ).toBeUndefined()

    // Distinct registry identities remain unequal outside launch-config status matching.
    expect(
      launchConfigRegistryEntriesEqual(
        {
          launchConfig: TEAMS_LAUNCH_CONFIG,
          registeredAt: 1,
          identity: { agentType: 'claude-agent-teams', tabId: TAB_A, leafId: LEAF_A }
        },
        {
          launchConfig: TEAMS_LAUNCH_CONFIG,
          registeredAt: 2,
          identity: { agentType: 'claude', tabId: TAB_A, leafId: LEAF_A }
        }
      )
    ).toBe(false)
  })

  it('drops bound permission flags when a different provider session starts in the same pane', () => {
    const store = useAppStore.getState()
    store.registerAgentLaunchConfig(PANE_A, TEAMS_LAUNCH_CONFIG, {
      agentType: 'claude-agent-teams',
      launchToken: 'tok-teams',
      tabId: TAB_A,
      leafId: LEAF_A
    })

    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'team', agentType: 'claude' },
      undefined,
      { updatedAt: 2000 },
      ROUTING_A,
      { launchToken: 'tok-teams', providerSession: CLAUDE_SESSION }
    )
    expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig).toEqual(
      TEAMS_LAUNCH_CONFIG
    )

    store.setAgentStatus(
      PANE_A,
      { state: 'working', prompt: 'next session', agentType: 'claude' },
      undefined,
      { updatedAt: 3000 },
      ROUTING_A,
      { launchToken: 'tok-teams', providerSession: CLAUDE_OTHER_SESSION }
    )
    const afterChange = useAppStore.getState()
    expect(afterChange.sleepingAgentSessionsByPaneKey[PANE_A]?.launchConfig).toBeUndefined()
    expect(afterChange.agentLaunchConfigByPaneKey[PANE_A]).toBeUndefined()
  })
})
