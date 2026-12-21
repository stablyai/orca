import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  confirmedForegroundProcessAgent,
  reattachLaunchRecordAgent
} from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import { resolveOpenTabOccupantAgent } from './open-tab-occupant-agent'
import type { ConnectPanePtySession } from '@/components/terminal-pane/pty-connection/connect-pane-pty-session'
import { installSleepingRecordAccess } from '@/components/terminal-pane/pty-connection/startup/sleeping-record-access'
import { resolveWindowsShiftEnterEncoding } from '@/components/terminal-pane/input/keyboard/terminal-windows-shift-enter'
import { hasCtrlEnterCsiUAuthorityForPane } from '@/components/terminal-pane/input/keyboard/terminal-ctrl-enter'
import { processReadAgent } from '@/components/sidebar/workspace-card/activity/title-derived-pane-agent-identity'
import { AgentStatusProjectionState } from '@/store/slices/agent-status/projection/agent-status-projection-state'
import {
  readTerminalLeafAgentTypes,
  stageTerminalLeafAgentTypes
} from '@/store/slices/agent-status/projection/agent-status-projection-terminal-types'

const TAB_ID = 'tab-16540'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const WORKTREE_ID = 'wt-16540'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const ROUTING = { tabId: TAB_ID, worktreeId: WORKTREE_ID }
const LAYOUT: TerminalLayoutSnapshot = {
  root: { type: 'leaf', leafId: LEAF_ID },
  activeLeafId: LEAF_ID,
  expandedLeafId: null
}

function makeSession(paneKey: string): ConnectPanePtySession {
  const partialSession = {
    cacheKey: paneKey,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    worktreeConnectionId: null,
    remotePtyIncarnationId: null,
    deps: {
      worktreeId: WORKTREE_ID,
      tabId: TAB_ID,
      cwd: '/repo',
      isVisibleRef: { current: true }
    },
    pane: {
      id: 1,
      leafId: LEAF_ID,
      terminal: { parser: { registerOscHandler: () => ({ dispose: () => {} }) } }
    },
    transport: {
      getPtyId: () => 'pty-16540',
      getConnectionId: () => null,
      getLocalSessionMetadata: () => ({ cwd: '/repo' })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies every ConnectPanePtySession field read by installSleepingRecordAccess.
  return partialSession as unknown as ConnectPanePtySession
}

function occupantAgent(title = 'Terminal 1') {
  const state = useAppStore.getState()
  return resolveOpenTabOccupantAgent({
    tabId: TAB_ID,
    title,
    defaultTitle: 'Terminal 1',
    layout: LAYOUT,
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    sleepingAgentSessionsByPaneKey: state.sleepingAgentSessionsByPaneKey,
    paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey
  })
}

beforeEach(() => {
  useAppStore.getState().dropAgentStatus(PANE_KEY)
  useAppStore.setState({
    tabsByWorktree: { [WORKTREE_ID]: [makeTab({ id: TAB_ID, worktreeId: WORKTREE_ID })] },
    terminalLayoutsByTabId: { [TAB_ID]: LAYOUT },
    paneForegroundAgentByPaneKey: {},
    sleepingAgentSessionsByPaneKey: {}
  })
})

describe('stale foreground agent identity (#16540)', () => {
  it('separates confirmed process reads from weaker reattach launch records and preserves pending ConPTY reconfirmation', () => {
    expect(
      confirmedForegroundProcessAgent({
        agent: 'claude',
        agentEvidence: 'process-read',
        routingRevoked: true,
        routingConfirmationPending: true,
        shellForeground: false
      })
    ).toBe('claude')
    expect(
      confirmedForegroundProcessAgent({
        agent: 'claude',
        agentEvidence: 'process-read',
        routingRevoked: true,
        shellForeground: false
      })
    ).toBeNull()
    expect(
      confirmedForegroundProcessAgent({
        agent: 'claude',
        agentEvidence: 'launch-record',
        shellForeground: false
      })
    ).toBeNull()

    expect(
      reattachLaunchRecordAgent({
        agent: 'claude',
        agentEvidence: 'launch-record',
        shellForeground: false
      })
    ).toBe('claude')
    expect(
      reattachLaunchRecordAgent({
        agent: 'claude',
        agentEvidence: 'launch-record',
        routingRevoked: true,
        shellForeground: false
      })
    ).toBeNull()
    expect(
      reattachLaunchRecordAgent({
        agent: 'claude',
        agentEvidence: 'launch-record',
        shellForeground: true
      })
    ).toBeNull()

    useAppStore.getState().setPaneForegroundAgent(PANE_KEY, {
      agent: 'claude',
      agentEvidence: 'launch-record',
      shellForeground: false
    })
    // Falls back to the reattach launch record when no stronger signal exists.
    expect(occupantAgent('Terminal 1')).toBe('claude')
    // Explicit title overrides a launch-record fallback.
    expect(occupantAgent('codex')).toBe('codex')

    // Completed focused hook overrides a launch-record fallback.
    useAppStore
      .getState()
      .setAgentStatus(
        PANE_KEY,
        { state: 'done', prompt: 'done', agentType: 'codex' },
        undefined,
        { updatedAt: 2000, turnStartedAt: 1000 },
        ROUTING
      )
    expect(occupantAgent('Terminal 1')).toBe('codex')

    // Sleeping session record overrides a launch-record fallback.
    useAppStore.getState().dropAgentStatus(PANE_KEY)
    useAppStore.setState({
      sleepingAgentSessionsByPaneKey: {
        [PANE_KEY]: {
          paneKey: PANE_KEY,
          tabId: TAB_ID,
          worktreeId: WORKTREE_ID,
          agent: 'codex',
          providerSession: { key: 'session_id', id: 'sess-1' },
          prompt: '',
          state: 'done',
          capturedAt: 1000,
          updatedAt: 1000
        }
      }
    })
    expect(occupantAgent('Terminal 1')).toBe('codex')
  })

  it('supersedes incompatible foreground display on accepted live hooks while preserving keyboard routing and compatible wrappers', () => {
    const store = useAppStore.getState()
    store.setPaneForegroundAgent(PANE_KEY, {
      agent: 'pi',
      agentEvidence: 'process-read',
      routingTrusted: true,
      shellForeground: false
    })
    const projection = new AgentStatusProjectionState()
    stageTerminalLeafAgentTypes(projection, useAppStore.getState(), new Set([PANE_KEY]))()
    expect(readTerminalLeafAgentTypes(projection, TAB_ID)).toEqual({ [LEAF_ID]: 'pi' })
    store.setAgentStatus(
      PANE_KEY,
      { state: 'working', prompt: 'task', agentType: 'codex' },
      undefined,
      { updatedAt: 2000, turnStartedAt: 1000 },
      ROUTING
    )
    const supersededPi = useAppStore.getState().paneForegroundAgentByPaneKey[PANE_KEY]
    expect(supersededPi).toEqual({
      agent: 'pi',
      agentEvidence: 'process-read',
      routingTrusted: true,
      displaySuperseded: true,
      shellForeground: false
    })
    expect(resolveWindowsShiftEnterEncoding({ foreground: supersededPi })).toBe('csi-u')
    expect(confirmedForegroundProcessAgent(supersededPi)).toBeNull()

    store.setAgentStatus(
      PANE_KEY,
      { state: 'done', prompt: 'task', agentType: 'codex' },
      undefined,
      { updatedAt: 3000, turnStartedAt: 1000 },
      ROUTING
    )
    expect(occupantAgent('Terminal 1')).toBe('codex')

    // Dropping the hook row must not resurrect a displaySuperseded entry in sidebar or leaf-type readers.
    store.dropAgentStatus(PANE_KEY)
    expect(processReadAgent(supersededPi, 'Terminal 1')).toBeNull()
    stageTerminalLeafAgentTypes(projection, useAppStore.getState(), new Set([PANE_KEY]))()
    expect(readTerminalLeafAgentTypes(projection, TAB_ID)).toEqual({})
    expect(resolveWindowsShiftEnterEncoding({ foreground: supersededPi })).toBe('csi-u')

    // A fresh process read clears displaySuperseded and restores confirmed display identity.
    store.setPaneForegroundAgent(PANE_KEY, {
      agent: 'pi',
      agentEvidence: 'process-read',
      routingTrusted: true,
      shellForeground: false
    })
    expect(
      confirmedForegroundProcessAgent(useAppStore.getState().paneForegroundAgentByPaneKey[PANE_KEY])
    ).toBe('pi')

    // Preserves revoked pending Ctrl+Enter capability while suppressing stale tab display.
    store.dropAgentStatus(PANE_KEY)
    store.setPaneForegroundAgent(PANE_KEY, {
      agent: 'droid',
      agentEvidence: 'process-read',
      routingRevoked: true,
      routingConfirmationPending: true,
      shellForeground: false
    })
    store.setAgentStatus(
      PANE_KEY,
      { state: 'working', prompt: 'next', agentType: 'codex' },
      undefined,
      { updatedAt: 4000, turnStartedAt: 3500 },
      ROUTING
    )
    const supersededDroid = useAppStore.getState().paneForegroundAgentByPaneKey[PANE_KEY]
    expect(supersededDroid).toEqual({
      agent: 'droid',
      agentEvidence: 'process-read',
      routingRevoked: true,
      routingConfirmationPending: true,
      displaySuperseded: true,
      shellForeground: false
    })
    expect(confirmedForegroundProcessAgent(supersededDroid)).toBeNull()
    expect(hasCtrlEnterCsiUAuthorityForPane(useAppStore.getState(), PANE_KEY)).toBe(true)

    // Compatible wrapper groups stay intact without displaySuperseded.
    store.dropAgentStatus(PANE_KEY)
    store.setPaneForegroundAgent(PANE_KEY, {
      agent: 'omp',
      agentEvidence: 'process-read',
      shellForeground: false
    })
    store.setAgentStatus(
      PANE_KEY,
      { state: 'working', prompt: 'wrap', agentType: 'pi' },
      undefined,
      { updatedAt: 5000, turnStartedAt: 4500 },
      ROUTING
    )
    expect(useAppStore.getState().paneForegroundAgentByPaneKey[PANE_KEY]).toEqual({
      agent: 'omp',
      agentEvidence: 'process-read',
      shellForeground: false
    })

    store.dropAgentStatus(PANE_KEY)
    store.setPaneForegroundAgent(PANE_KEY, {
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false
    })
    store.setAgentStatus(
      PANE_KEY,
      { state: 'working', prompt: 'teams', agentType: 'claude-agent-teams' },
      undefined,
      { updatedAt: 6000, turnStartedAt: 5500 },
      ROUTING
    )
    expect(useAppStore.getState().paneForegroundAgentByPaneKey[PANE_KEY]).toEqual({
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false
    })

    // Restored unconfirmed rows and done hooks do not supersede foreground entries.
    store.dropAgentStatus(PANE_KEY)
    store.setPaneForegroundAgent(PANE_KEY, {
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false
    })
    store.setAgentStatus(
      PANE_KEY,
      { state: 'working', prompt: 'old', agentType: 'codex', restoredUnconfirmed: true },
      undefined,
      { updatedAt: 7000, turnStartedAt: 6500 },
      ROUTING
    )
    expect(useAppStore.getState().paneForegroundAgentByPaneKey[PANE_KEY]).toEqual({
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false
    })

    store.dropAgentStatus(PANE_KEY)
    store.setPaneForegroundAgent(PANE_KEY, {
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false
    })
    store.setAgentStatus(
      PANE_KEY,
      { state: 'done', prompt: 'finished', agentType: 'codex' },
      undefined,
      { updatedAt: 8000, turnStartedAt: 7500 },
      ROUTING
    )
    expect(useAppStore.getState().paneForegroundAgentByPaneKey[PANE_KEY]).toEqual({
      agent: 'claude',
      agentEvidence: 'process-read',
      shellForeground: false
    })
  })

  it('does not let daemon launch metadata overwrite a live confirmed process-read of a different agent', () => {
    useAppStore.getState().setPaneForegroundAgent(PANE_KEY, {
      agent: 'codex',
      agentEvidence: 'process-read',
      routingTrusted: true,
      shellForeground: false
    })
    const session = makeSession(PANE_KEY)
    installSleepingRecordAccess(session)

    session.registerEffectiveLaunchConfig(undefined, { launchAgent: 'claude' })
    expect(useAppStore.getState().paneForegroundAgentByPaneKey[PANE_KEY]).toEqual({
      agent: 'codex',
      agentEvidence: 'process-read',
      routingTrusted: true,
      shellForeground: false
    })
  })
})
