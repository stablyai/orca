import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../../terminal/output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { selectFreshAgentRowForMobileTab } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { buildRuntimeMobileAgentStatus } from './runtime-mobile-agent-status-builder'
import { demoteRuntimeMobileAgentStatus } from './runtime-mobile-agent-status-evidence'
import { renewRuntimeMobileAgentStatusFromPtyTitle } from './runtime-mobile-agent-status-projection'
import { projectRuntimeMobileSessionTabs } from './runtime-mobile-session-projection'
import type { RuntimeMobileSessionProjectionHost } from './runtime-mobile-session-projection-contract'

function makePty(overrides: Partial<RuntimePtyWorktreeRecord> = {}): RuntimePtyWorktreeRecord {
  return {
    ptyId: 'pty-1',
    incarnationId: null,
    worktreeId: 'wt-1',
    connectionId: null,
    runtimeSessionOwned: false,
    isWsl: null,
    wslDistro: null,
    launchConfig: null,
    launchToken: null,
    launchIncarnationId: null,
    launchAgent: 'claude',
    launchCommandAgent: null,
    agentSessionOwners: [],
    foregroundAgent: null,
    connected: true,
    disconnectedAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastAgentStatusStartedAtEpochMs: null,
    lastAgentStatusRichInvalidatedAtEpochMs: null,
    lastOscTitle: null,
    lastOscTitleAt: null,
    lastOscTitleEpochMs: null,
    managementTitle: null,
    managementTitleAt: null,
    controllerTitle: null,
    title: null,
    titleUpdatedAt: null,
    lastOutputAt: null,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailPreview: '',
    waitBlockedAt: null,
    ...overrides
  }
}

function makeProjectionHost(
  hookRows: AgentStatusIpcPayload[],
  pty: RuntimePtyWorktreeRecord
): RuntimeMobileSessionProjectionHost {
  return {
    tabs: new Map(),
    leaves: new Map(),
    ptysById: new Map([[pty.ptyId, pty]]),
    getPtyAvailability: () => true,
    isSessionTitlePublisher: () => false,
    getLiveBrowserTabs: () => new Map(),
    isRendererOwnedMobileBrowserTab: () => false,
    getProviderSessionRows: () => hookRows,
    getProviderSessionSnapshot: () => hookRows,
    getStatusRows: () => hookRows,
    getLeafKey: (tabId, leafId) => `${tabId}:${leafId.replace('pane:', '')}`,
    findPty: () => pty,
    getRetainedStatus: () => null,
    getTrackedTitle: () => null,
    getUntypedLaunchSessionOptions: () => undefined,
    getTitleDisplayClear: () => null,
    issuePtyHandle: () => 'handle-1',
    recordPty: () => pty,
    buildPtyStatus: (targetPty, tab, handle, retained, getRows) =>
      buildRuntimeMobileAgentStatus(targetPty, tab, handle, retained, getRows, {
        getPaneKey: () => 'tab-1:1',
        getLeaf: () => null,
        getTrackedTitle: () => null
      }),
    sanitizeGroups: (groups) => groups,
    pruneGroupLayout: (layout) => layout ?? null,
    collectTabIds: (tabs) => new Set(tabs.map((tab) => tab.id))
  }
}

describe('shared executionHost preservation across mobile projection paths (#82532)', () => {
  const now = Date.now()
  const sharedSession = { key: 'session_id' as const, id: 'claude-attach-sess' }
  const localSession = { key: 'session_id' as const, id: 'claude-local-sess' }

  it('preserves executionHost: "shared" in buildTitleOnlyStatus during PTY title renewal', () => {
    const status: AgentStatusEntry = {
      state: 'working',
      prompt: 'working',
      updatedAt: now - 5_000,
      stateStartedAt: now - 5_000,
      paneKey: 'tab-1:leaf-1',
      stateHistory: [],
      agentType: 'claude',
      providerSession: sharedSession,
      executionHost: 'shared',
      orcaSessionId: 'orca-shared-1'
    }
    const pty = makePty({
      lastAgentStatus: 'working',
      lastOscTitle: '✳ Claude Code',
      lastOscTitleAt: now,
      lastOscTitleEpochMs: now,
      lastAgentStatusStartedAtEpochMs: now - 1_000,
      lastAgentStatusRichInvalidatedAtEpochMs: now - 4_000
    })

    const renewed = renewRuntimeMobileAgentStatusFromPtyTitle(status, pty)
    expect(renewed).toMatchObject({
      state: 'working',
      providerSession: sharedSession,
      executionHost: 'shared',
      orcaSessionId: 'orca-shared-1'
    })
  })

  it('preserves executionHost: "shared" when demoteRuntimeMobileAgentStatus demotes a status to done', () => {
    const status: AgentStatusEntry = {
      state: 'working',
      prompt: 'running',
      updatedAt: now - 2_000,
      stateStartedAt: now - 2_000,
      paneKey: 'tab-1:leaf-1',
      stateHistory: [],
      agentType: 'claude',
      providerSession: sharedSession,
      executionHost: 'shared',
      orcaSessionId: 'orca-shared-2'
    }
    const pty = makePty({ lastOscTitleEpochMs: now })

    const demoted = demoteRuntimeMobileAgentStatus(status, pty)
    expect(demoted).toMatchObject({
      state: 'done',
      providerSession: sharedSession,
      executionHost: 'shared',
      orcaSessionId: 'orca-shared-2'
    })
  })

  it('keeps executionHost: "shared" on RuntimeAgentRowSnapshot returned by selectFreshAgentRowForMobileTab', () => {
    const hookRow: AgentStatusIpcPayload = {
      paneKey: 'tab-1:leaf-1',
      connectionId: null,
      terminalHandle: 'handle-1',
      agentType: 'claude',
      state: 'done',
      prompt: '',
      stateStartedAt: now,
      receivedAt: now,
      providerSession: sharedSession,
      executionHost: 'shared',
      orcaSessionId: 'orca-shared-3'
    }

    const retained = selectFreshAgentRowForMobileTab({
      paneKey: 'tab-1:leaf-1',
      terminalHandle: 'handle-1',
      hookRows: [hookRow]
    })

    expect(retained).toMatchObject({
      providerSession: sharedSession,
      executionHost: 'shared',
      orcaSessionId: 'orca-shared-3'
    })

    const built = buildRuntimeMobileAgentStatus(
      makePty({ lastOscTitle: 'Claude Code', lastOscTitleAt: now, lastOscTitleEpochMs: now }),
      {
        type: 'terminal',
        id: 'tab-1',
        parentTabId: 'tab-1',
        leafId: 'pane:1',
        title: 'Claude',
        ptyId: 'pty-1',
        isActive: true
      },
      'handle-1',
      retained,
      () => [],
      {
        getPaneKey: () => 'tab-1:leaf-1',
        getLeaf: () => null,
        getTrackedTitle: () => null
      }
    )

    expect(built.agentStatus).toMatchObject({
      providerSession: sharedSession,
      executionHost: 'shared',
      orcaSessionId: 'orca-shared-3'
    })
  })

  it('syncs and clears executionHost: "shared" when projectRuntimeMobileSessionTabs adopts a newer hook session', () => {
    const baseSnapshot = (agentStatus: AgentStatusEntry): RuntimeMobileSessionTabsSnapshot => ({
      worktree: 'wt-1',
      publicationEpoch: 'epoch-1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: 'tab-1',
      activeTabType: 'terminal',
      tabs: [
        {
          type: 'terminal',
          id: 'tab-1',
          parentTabId: 'tab-1',
          leafId: 'pane:1',
          title: 'Claude Code',
          ptyId: 'pty-1',
          launchAgent: 'claude',
          agentStatus,
          isActive: true
        }
      ]
    })

    const pty = makePty({
      lastAgentStatus: 'working',
      lastOscTitle: '✳ Claude Code',
      lastOscTitleAt: now - 10_000,
      lastOscTitleEpochMs: now - 10_000
    })

    const sharedHookRow: AgentStatusIpcPayload = {
      paneKey: 'tab-1:1',
      connectionId: null,
      terminalHandle: 'handle-1',
      agentType: 'claude',
      state: 'working',
      prompt: '',
      stateStartedAt: now,
      receivedAt: now,
      providerSession: sharedSession,
      executionHost: 'shared',
      orcaSessionId: 'orca-shared-4'
    }
    const adoptedShared = projectRuntimeMobileSessionTabs(
      baseSnapshot({
        state: 'working',
        prompt: '',
        updatedAt: now - 5_000,
        stateStartedAt: now - 5_000,
        paneKey: 'tab-1:1',
        stateHistory: [],
        agentType: 'claude'
      }),
      makeProjectionHost([sharedHookRow], pty)
    )
    const adoptedTab = adoptedShared.tabs[0]
    expect(adoptedTab?.type).toBe('terminal')
    if (adoptedTab?.type === 'terminal') {
      expect(adoptedTab.agentStatus).toMatchObject({
        providerSession: sharedSession,
        executionHost: 'shared',
        orcaSessionId: 'orca-shared-4'
      })
    }

    const localHookRow: AgentStatusIpcPayload = {
      paneKey: 'tab-1:1',
      connectionId: null,
      terminalHandle: 'handle-1',
      agentType: 'claude',
      state: 'working',
      prompt: '',
      stateStartedAt: now + 1_000,
      receivedAt: now + 1_000,
      providerSession: localSession
    }
    const replacedLocal = projectRuntimeMobileSessionTabs(
      baseSnapshot({
        state: 'working',
        prompt: '',
        updatedAt: now,
        stateStartedAt: now,
        paneKey: 'tab-1:1',
        stateHistory: [],
        agentType: 'claude',
        providerSession: sharedSession,
        executionHost: 'shared',
        orcaSessionId: 'orca-shared-4'
      }),
      makeProjectionHost([localHookRow], pty)
    )
    const replacedTab = replacedLocal.tabs[0]
    expect(replacedTab?.type).toBe('terminal')
    if (replacedTab?.type === 'terminal') {
      expect(replacedTab.agentStatus?.providerSession).toEqual(localSession)
      expect(replacedTab.agentStatus?.executionHost).toBeUndefined()
      expect(replacedTab.agentStatus?.orcaSessionId).toBeUndefined()
    }
  })
})
