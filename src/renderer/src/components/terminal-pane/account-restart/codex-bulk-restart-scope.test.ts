// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  collectCodexBulkRestartGroup,
  evaluateCodexBulkRestartPlan,
  freezeCodexBulkRestartSnapshot,
  resolveCodexBulkRuntimeLaneKey,
  selectCodexBulkRestartPeerCount
} from './codex-bulk-restart-scope'
import { revalidateFrozenCodexBulkRestart } from './codex-bulk-restart-execution'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { personWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'

const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'
const LEAF_3 = '33333333-3333-4333-8333-333333333333'
const LEAF_4 = '44444444-4444-4444-8444-444444444444'
const LEAF_5 = '55555555-5555-4555-8555-555555555555'

function makeTab(id: string, worktreeId: string, ptyId: string, startupCwd?: string) {
  return {
    id,
    worktreeId,
    title: id,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    ptyId,
    ...(startupCwd !== undefined ? { startupCwd } : {})
  }
}

function makeLayout(leafId: string, ptyId: string) {
  return {
    root: { type: 'leaf' as const, leafId },
    ptyIdsByLeafId: { [leafId]: ptyId },
    titlesByLeafId: {},
    activeLeafId: leafId,
    expandedLeafId: null
  }
}

function makeDoneCodexStatus(
  tabId: string,
  leafId: string,
  overrides: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  const paneKey = makePaneKey(tabId, leafId)
  return {
    state: 'done',
    prompt: '',
    updatedAt: 1000,
    stateStartedAt: 900,
    turnEndedAt: 1000,
    agentType: 'codex',
    paneKey,
    tabId,
    stateHistory: [],
    providerSession: {
      key: 'session_id',
      id: `sess-${tabId}`,
      cwd: '/repo/wt-a'
    },
    ...overrides
  }
}

describe('codex bulk restart scope and confirmation gate invariants', () => {
  beforeEach(() => {
    const stubRepo = {
      id: 'repo-1',
      name: 'repo-1',
      path: '/repo',
      worktreeBasePath: '/repo-wt',
      defaultBranch: 'main'
    }
    const stubWorktreeA = {
      id: 'wt-a',
      repoId: 'repo-1',
      path: '/repo/wt-a',
      branch: 'main',
      isBare: false,
      isMain: true
    }
    const stubWorktreeB = {
      id: 'wt-b',
      repoId: 'repo-1',
      path: '/repo/wt-b',
      branch: 'feat',
      isBare: false,
      isMain: false
    }
    const stubFolder = { id: 'folder-1', name: 'Folder', folderPath: '/tmp/folder-1' }
    useAppStore.setState({
      settings: getDefaultSettings('/tmp'),
      repos: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only repo fields read by bulk scope helpers.
        stubRepo as never
      ],
      projects: [],
      worktreesByRepo: {
        'repo-1': [
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only worktree fields read by bulk scope helpers.
          stubWorktreeA as never,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only worktree fields read by bulk scope helpers.
          stubWorktreeB as never
        ]
      },
      folderWorkspaces: [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only folder fields read by bulk scope helpers.
        stubFolder as never
      ],
      tabsByWorktree: {},
      ptyIdsByTabId: {},
      terminalLayoutsByTabId: {},
      codexRestartNoticeByPtyId: {},
      pendingPaneAccountRestarts: {},
      agentStatusByPaneKey: acceptedAgentStatuses(),
      lastTerminalInputAtByPaneKey: {},
      sleepingAgentSessionsByPaneKey: {}
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('partitions owned workspaces, runtime lanes, destination IDs, and fails closed on missing/unsupported provenance', () => {
    const ptyHostA = 'pty-host-a'
    const ptyHostFolder = 'pty-host-folder'
    const ptyHostSameLabelOtherId = 'pty-host-other-id'
    const ptyHostSystemDefault = 'pty-host-sys-default'
    const ptyHostDismissed = 'pty-host-dismissed'
    const ptyHostQueued = 'pty-host-queued'
    const ptyHostNoLane = 'pty-host-no-lane'
    const ptyWslUbuntuLocal1 = 'pty-wsl-ubuntu-1'
    const ptyWslUbuntuLocal2 = 'pty-wsl-ubuntu-2'
    const ptyWslDebianLocal = 'pty-wsl-debian'
    const ptyWslUbuntuOrcad = toRemoteRuntimePtyId('pty-1', 'env-wsl')
    const ptyRemoteEnv1A = toRemoteRuntimePtyId('pty-1', 'env-prod')
    const ptyRemoteEnv1B = toRemoteRuntimePtyId('pty-2', 'env-prod')
    const ptyRemoteEnv2 = toRemoteRuntimePtyId('pty-1', 'env-staging')
    const ptyRemoteUnattributed = toRemoteRuntimePtyId('pty-1', null)
    const ptySsh = 'ssh:conn-1@@pty-1'
    const ptyTeammate = 'pty-teammate'
    const teammateWorkspaceKey = personWorkspaceKey({
      folderWorkspaceId: 'folder-1',
      botId: 'bot-1',
      accountId: 'alice'
    })

    useAppStore.setState({
      tabsByWorktree: {
        'wt-a': [
          makeTab('t-host-a', 'wt-a', ptyHostA),
          makeTab('t-host-other-id', 'wt-a', ptyHostSameLabelOtherId),
          makeTab('t-host-sys', 'wt-a', ptyHostSystemDefault),
          makeTab('t-host-dis', 'wt-a', ptyHostDismissed),
          makeTab('t-host-q', 'wt-a', ptyHostQueued),
          makeTab('t-host-nolane', 'wt-a', ptyHostNoLane),
          makeTab('t-wsl-u1', 'wt-a', ptyWslUbuntuLocal1),
          makeTab('t-wsl-d', 'wt-a', ptyWslDebianLocal)
        ],
        'folder:folder-1': [
          makeTab('t-host-folder', 'folder:folder-1', ptyHostFolder),
          makeTab('t-wsl-u2', 'folder:folder-1', ptyWslUbuntuLocal2)
        ],
        'wt-b': [
          makeTab('t-orcad-wsl', 'wt-b', ptyWslUbuntuOrcad),
          makeTab('t-rem-1a', 'wt-b', ptyRemoteEnv1A),
          makeTab('t-rem-1b', 'wt-b', ptyRemoteEnv1B),
          makeTab('t-rem-2', 'wt-b', ptyRemoteEnv2),
          makeTab('t-rem-unattr', 'wt-b', ptyRemoteUnattributed),
          makeTab('t-ssh', 'wt-b', ptySsh)
        ],
        [teammateWorkspaceKey]: [makeTab('t-teammate', teammateWorkspaceKey, ptyTeammate)]
      },
      ptyIdsByTabId: {
        't-host-a': [ptyHostA],
        't-host-other-id': [ptyHostSameLabelOtherId],
        't-host-sys': [ptyHostSystemDefault],
        't-host-dis': [ptyHostDismissed],
        't-host-q': [ptyHostQueued],
        't-host-nolane': [ptyHostNoLane],
        't-wsl-u1': [ptyWslUbuntuLocal1],
        't-wsl-d': [ptyWslDebianLocal],
        't-host-folder': [ptyHostFolder],
        't-wsl-u2': [ptyWslUbuntuLocal2],
        't-orcad-wsl': [ptyWslUbuntuOrcad],
        't-rem-1a': [ptyRemoteEnv1A],
        't-rem-1b': [ptyRemoteEnv1B],
        't-rem-2': [ptyRemoteEnv2],
        't-rem-unattr': [ptyRemoteUnattributed],
        't-ssh': [ptySsh],
        't-teammate': [ptyTeammate]
      },
      codexRestartNoticeByPtyId: {
        [ptyHostA]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'shared@example.com',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'host'
        },
        [ptyHostFolder]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'shared@example.com',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'host'
        },
        [ptyHostSameLabelOtherId]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'shared@example.com',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-2',
          laneKey: 'host'
        },
        [ptyHostSystemDefault]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'System default',
          previousAccountId: 'acct-old',
          nextAccountId: null,
          laneKey: 'host'
        },
        [ptyHostDismissed]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'shared@example.com',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'host',
          dismissed: true
        },
        [ptyHostQueued]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'shared@example.com',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'host',
          restartRequested: true
        },
        [ptyHostNoLane]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'shared@example.com',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1'
        },
        [ptyWslUbuntuLocal1]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'wsl:Ubuntu'
        },
        [ptyWslUbuntuLocal2]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'wsl:Ubuntu'
        },
        [ptyWslDebianLocal]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'wsl:Debian'
        },
        [ptyWslUbuntuOrcad]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'wsl:Ubuntu'
        },
        [ptyRemoteEnv1A]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'env:env-prod'
        },
        [ptyRemoteEnv1B]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'env:env-prod'
        },
        [ptyRemoteEnv2]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'env:env-staging'
        },
        [ptyRemoteUnattributed]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'remote-runtime'
        },
        [ptySsh]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'ssh-connection'
        },
        [ptyTeammate]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'shared@example.com',
          previousAccountId: 'acct-old',
          nextAccountId: 'acct-work-1',
          laneKey: 'host'
        }
      }
    })

    const state = useAppStore.getState()

    // Owned host worktree + folder workspace match; distinct IDs, system default, dismissed, queued, missing lane, and teammate excluded.
    expect(collectCodexBulkRestartGroup(state, ptyHostA)?.candidates.map((c) => c.ptyId)).toEqual([
      ptyHostA,
      ptyHostFolder
    ])
    expect(selectCodexBulkRestartPeerCount(state, ptyHostA)).toBe(2)

    // Same email label with different account ID stays isolated.
    expect(
      collectCodexBulkRestartGroup(state, ptyHostSameLabelOtherId)?.candidates.map((c) => c.ptyId)
    ).toEqual([ptyHostSameLabelOtherId])
    expect(selectCodexBulkRestartPeerCount(state, ptyHostSameLabelOtherId)).toBe(1)

    // System default stays isolated.
    expect(
      collectCodexBulkRestartGroup(state, ptyHostSystemDefault)?.candidates.map((c) => c.ptyId)
    ).toEqual([ptyHostSystemDefault])

    // Local WSL Ubuntu spans worktree + folder, stays isolated from local WSL Debian AND from orcad remote WSL Ubuntu!
    expect(
      collectCodexBulkRestartGroup(state, ptyWslUbuntuLocal1)?.candidates.map((c) => c.ptyId)
    ).toEqual([ptyWslUbuntuLocal1, ptyWslUbuntuLocal2])
    expect(selectCodexBulkRestartPeerCount(state, ptyWslUbuntuLocal1)).toBe(2)
    expect(
      collectCodexBulkRestartGroup(state, ptyWslDebianLocal)?.candidates.map((c) => c.ptyId)
    ).toEqual([ptyWslDebianLocal])
    expect(
      collectCodexBulkRestartGroup(state, ptyWslUbuntuOrcad)?.candidates.map((c) => c.ptyId)
    ).toEqual([ptyWslUbuntuOrcad])
    expect(selectCodexBulkRestartPeerCount(state, ptyWslUbuntuOrcad)).toBe(1)

    // Remote environments group within their own environment ID only.
    expect(
      collectCodexBulkRestartGroup(state, ptyRemoteEnv1A)?.candidates.map((c) => c.ptyId)
    ).toEqual([ptyRemoteEnv1A, ptyRemoteEnv1B])
    expect(selectCodexBulkRestartPeerCount(state, ptyRemoteEnv1A)).toBe(2)
    expect(
      collectCodexBulkRestartGroup(state, ptyRemoteEnv2)?.candidates.map((c) => c.ptyId)
    ).toEqual([ptyRemoteEnv2])

    // Missing lane provenance, unattributed remote, and SSH fail closed out of bulk (N = 1).
    expect(resolveCodexBulkRuntimeLaneKey(ptyHostNoLane, undefined)).toBeNull()
    expect(collectCodexBulkRestartGroup(state, ptyHostNoLane)).toBeNull()
    expect(selectCodexBulkRestartPeerCount(state, ptyHostNoLane)).toBe(1)
    expect(resolveCodexBulkRuntimeLaneKey(ptyRemoteUnattributed, 'remote-runtime')).toBeNull()
    expect(resolveCodexBulkRuntimeLaneKey(ptySsh, 'ssh-connection')).toBeNull()
  })

  it('requires positive per-PTY host attention for direct execution and flags fresh, busy, unmounted remote, and multi-worktree risk', () => {
    useAppStore.setState({
      tabsByWorktree: {
        'wt-a': [makeTab('tab-1', 'wt-a', 'pty-1'), makeTab('tab-2', 'wt-a', 'pty-2')]
      },
      ptyIdsByTabId: { 'tab-1': ['pty-1'], 'tab-2': ['pty-2'] },
      terminalLayoutsByTabId: {
        'tab-1': makeLayout(LEAF_1, 'pty-1'),
        'tab-2': makeLayout(LEAF_2, 'pty-2')
      },
      codexRestartNoticeByPtyId: {
        'pty-1': {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'host'
        },
        'pty-2': {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'host'
        }
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [makePaneKey('tab-1', LEAF_1), makeDoneCodexStatus('tab-1', LEAF_1)],
        [makePaneKey('tab-2', LEAF_2), makeDoneCodexStatus('tab-2', LEAF_2)]
      ])
    })

    const state = useAppStore.getState()
    const group = collectCodexBulkRestartGroup(state, 'pty-1')!

    // Synchronous check on 1-worktree locally idle & resumable panes does not trigger confirmation yet.
    const syncPlan = evaluateCodexBulkRestartPlan(state, group)
    expect(syncPlan.requiresConfirmation).toBe(false)

    // Positive per-PTY attention for EVERY candidate allows direct execution.
    const positivePlan = evaluateCodexBulkRestartPlan(state, group, {
      attentionByWorktreeId: {
        'wt-a': {
          'pty-1': { lastInputAt: 500, shownRemotely: false },
          'pty-2': { lastInputAt: 500, shownRemotely: false }
        }
      }
    })
    expect(positivePlan.requiresConfirmation).toBe(false)

    // Empty local attention map fails closed as uncertain (D2-2).
    const emptyMapPlan = evaluateCodexBulkRestartPlan(state, group, {
      attentionByWorktreeId: { 'wt-a': {} }
    })
    expect(emptyMapPlan.requiresConfirmation).toBe(true)
    expect(emptyMapPlan.uncertainCount).toBe(2)

    // Host-only phone draft or shownRemotely flags busy (D2-2).
    const phoneDraftPlan = evaluateCodexBulkRestartPlan(state, group, {
      attentionByWorktreeId: {
        'wt-a': {
          'pty-1': { lastInputAt: 500, shownRemotely: false },
          'pty-2': { lastInputAt: 2000, shownRemotely: false }
        }
      }
    })
    expect(phoneDraftPlan.requiresConfirmation).toBe(true)
    expect(phoneDraftPlan.busyCount).toBe(1)

    const shownRemotelyPlan = evaluateCodexBulkRestartPlan(state, group, {
      attentionByWorktreeId: {
        'wt-a': {
          'pty-1': { lastInputAt: 500, shownRemotely: true },
          'pty-2': { lastInputAt: 500, shownRemotely: false }
        }
      }
    })
    expect(shownRemotelyPlan.requiresConfirmation).toBe(true)
    expect(shownRemotelyPlan.busyCount).toBe(1)

    // No-leaf pane counts as both fresh and uncertain.
    useAppStore.setState({
      terminalLayoutsByTabId: { 'tab-1': makeLayout(LEAF_1, 'pty-1') }
    })
    const noLeafState = useAppStore.getState()
    const noLeafPlan = evaluateCodexBulkRestartPlan(
      noLeafState,
      collectCodexBulkRestartGroup(noLeafState, 'pty-1')!
    )
    expect(noLeafPlan.requiresConfirmation).toBe(true)
    expect(noLeafPlan.freshCount).toBe(1)
    expect(noLeafPlan.uncertainCount).toBe(1)

    // Unmounted foreign PTY classifies as uncertain at the gate (C6).
    const remoteP1 = toRemoteRuntimePtyId('p1', 'env-1')
    const remoteP2 = toRemoteRuntimePtyId('p2', 'env-1')
    useAppStore.setState({
      tabsByWorktree: {
        'wt-a': [makeTab('tab-r1', 'wt-a', remoteP1), makeTab('tab-r2', 'wt-a', remoteP2)]
      },
      ptyIdsByTabId: { 'tab-r1': [remoteP1], 'tab-r2': [remoteP2] },
      terminalLayoutsByTabId: {
        'tab-r1': makeLayout(LEAF_1, remoteP1),
        'tab-r2': makeLayout(LEAF_2, remoteP2)
      },
      codexRestartNoticeByPtyId: {
        [remoteP1]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'env:env-1'
        },
        [remoteP2]: {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'env:env-1'
        }
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [makePaneKey('tab-r1', LEAF_1), makeDoneCodexStatus('tab-r1', LEAF_1)],
        [makePaneKey('tab-r2', LEAF_2), makeDoneCodexStatus('tab-r2', LEAF_2)]
      ])
    })
    const remoteState = useAppStore.getState()
    const remotePlan = evaluateCodexBulkRestartPlan(
      remoteState,
      collectCodexBulkRestartGroup(remoteState, remoteP1)!
    )
    expect(remotePlan.requiresConfirmation).toBe(true)
    expect(remotePlan.uncertainCount).toBe(2)
    expect(remotePlan.assessments.every((a) => a.wasBusyOrUncertain)).toBe(true)
  })

  it('freezes confirmation candidates without silent expansion, respects dismiss/close/retarget, and re-prompts on idle->busy or fresh->busy escalation', () => {
    useAppStore.setState({
      tabsByWorktree: {
        'wt-a': [makeTab('tab-1', 'wt-a', 'pty-1')],
        'wt-b': [makeTab('tab-2', 'wt-b', 'pty-2'), makeTab('tab-3', 'wt-b', 'pty-3')]
      },
      ptyIdsByTabId: { 'tab-1': ['pty-1'], 'tab-2': ['pty-2'], 'tab-3': ['pty-3'] },
      terminalLayoutsByTabId: {
        'tab-1': makeLayout(LEAF_1, 'pty-1'),
        'tab-2': makeLayout(LEAF_2, 'pty-2'),
        'tab-3': makeLayout(LEAF_3, 'pty-3')
      },
      codexRestartNoticeByPtyId: {
        'pty-1': {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'host'
        },
        'pty-2': {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'host'
        },
        'pty-3': {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'host'
        }
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [makePaneKey('tab-1', LEAF_1), makeDoneCodexStatus('tab-1', LEAF_1)],
        [makePaneKey('tab-2', LEAF_2), makeDoneCodexStatus('tab-2', LEAF_2)],
        // Fresh-only idle pane (no providerSession) so wasFresh=true, wasBusyOrUncertain=false (C1).
        [
          makePaneKey('tab-3', LEAF_3),
          makeDoneCodexStatus('tab-3', LEAF_3, { providerSession: undefined })
        ]
      ])
    })

    const initial = useAppStore.getState()
    const plan = evaluateCodexBulkRestartPlan(
      initial,
      collectCodexBulkRestartGroup(initial, 'pty-1')!
    )
    expect(plan.requiresConfirmation).toBe(true)
    expect(plan.freshCount).toBe(1)
    expect(plan.busyCount).toBe(0)
    const snapshot = freezeCodexBulkRestartSnapshot('pty-1', plan)
    expect(snapshot.candidates.find((c) => c.ptyId === 'pty-3')).toMatchObject({
      wasFresh: true,
      wasBusyOrUncertain: false
    })

    // Add a new pane, dismiss pty-2 while confirmation is open -> never expands and drops dismissed pty-2 (C2).
    useAppStore.setState({
      tabsByWorktree: {
        ...initial.tabsByWorktree,
        'wt-a': [...initial.tabsByWorktree['wt-a'], makeTab('tab-4', 'wt-a', 'pty-4')]
      },
      ptyIdsByTabId: { ...initial.ptyIdsByTabId, 'tab-4': ['pty-4'] },
      terminalLayoutsByTabId: {
        ...initial.terminalLayoutsByTabId,
        'tab-4': makeLayout(LEAF_4, 'pty-4')
      },
      codexRestartNoticeByPtyId: {
        ...initial.codexRestartNoticeByPtyId,
        'pty-2': { ...initial.codexRestartNoticeByPtyId['pty-2'], dismissed: true },
        'pty-4': {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'host'
        }
      }
    })

    // Local-only recheck without host attention must still pass when no pane escalated (C1).
    const cleanRecheck = revalidateFrozenCodexBulkRestart(useAppStore.getState(), snapshot)
    expect(cleanRecheck.kind).toBe('ready')
    if (cleanRecheck.kind === 'ready') {
      expect(cleanRecheck.survivors.map((s) => s.ptyId)).toEqual(['pty-1', 'pty-3'])
    }

    // Fresh -> busy transition on pty-3 MUST require renewed consent (C1 + D2-2).
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        [makePaneKey('tab-1', LEAF_1), makeDoneCodexStatus('tab-1', LEAF_1)],
        [
          makePaneKey('tab-3', LEAF_3),
          makeDoneCodexStatus('tab-3', LEAF_3, { state: 'working', providerSession: undefined })
        ]
      ])
    })
    const escalated = revalidateFrozenCodexBulkRestart(useAppStore.getState(), snapshot)
    expect(escalated.kind).toBe('renew-consent')
    if (escalated.kind === 'renew-consent') {
      expect(escalated.updatedSnapshot.busyCount).toBe(1)
      expect(escalated.updatedSnapshot.candidates.map((c) => c.ptyId)).toEqual(['pty-1', 'pty-3'])
    }

    // Idle -> fresh transition on pty-1 also requires renewed consent.
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          makePaneKey('tab-1', LEAF_1),
          makeDoneCodexStatus('tab-1', LEAF_1, { providerSession: undefined })
        ],
        [
          makePaneKey('tab-3', LEAF_3),
          makeDoneCodexStatus('tab-3', LEAF_3, { providerSession: undefined })
        ]
      ])
    })
    const freshEscalated = revalidateFrozenCodexBulkRestart(useAppStore.getState(), snapshot)
    expect(freshEscalated.kind).toBe('renew-consent')
  })

  it('falls back to worktree path when tab startupCwd is unset so resumable panes stay non-fresh (C3)', () => {
    useAppStore.setState({
      tabsByWorktree: {
        'wt-a': [makeTab('tab-1', 'wt-a', 'pty-1'), makeTab('tab-5', 'wt-a', 'pty-5')]
      },
      ptyIdsByTabId: { 'tab-1': ['pty-1'], 'tab-5': ['pty-5'] },
      terminalLayoutsByTabId: {
        'tab-1': makeLayout(LEAF_1, 'pty-1'),
        'tab-5': makeLayout(LEAF_5, 'pty-5')
      },
      codexRestartNoticeByPtyId: {
        'pty-1': {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'host'
        },
        'pty-5': {
          previousAccountLabel: 'Personal',
          nextAccountLabel: 'Work',
          previousAccountId: 'a',
          nextAccountId: 'b',
          laneKey: 'host'
        }
      },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [makePaneKey('tab-1', LEAF_1), makeDoneCodexStatus('tab-1', LEAF_1)],
        [makePaneKey('tab-5', LEAF_5), makeDoneCodexStatus('tab-5', LEAF_5)]
      ])
    })

    const state = useAppStore.getState()
    const group = collectCodexBulkRestartGroup(state, 'pty-1')!
    const plan = evaluateCodexBulkRestartPlan(state, group)
    expect(group.candidates.every((candidate) => candidate.startupCwd === null)).toBe(true)
    expect(plan.freshCount).toBe(0)
  })
})
