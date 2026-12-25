import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { ConnectPanePtySession } from '@/components/terminal-pane/pty-connection/connect-pane-pty-session'
import { installSleepingRecordAccess } from '@/components/terminal-pane/pty-connection/startup/sleeping-record-access'
import { resolveOpenTabOccupantAgent } from './open-tab-occupant-agent'

const TAB_ID = 'tab-1'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const WORKTREE_ID = 'wt-1'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`
const LAYOUT: TerminalLayoutSnapshot = {
  root: { type: 'leaf', leafId: LEAF_ID },
  activeLeafId: LEAF_ID,
  expandedLeafId: null
}

function makeSession(): ConnectPanePtySession {
  const partialSession = {
    cacheKey: PANE_KEY,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    worktreeConnectionId: null,
    remotePtyIncarnationId: null,
    deps: { worktreeId: WORKTREE_ID, tabId: TAB_ID, cwd: '/repo', isVisibleRef: { current: true } },
    pane: { id: 1, leafId: LEAF_ID },
    transport: { getPtyId: () => 'pty-1', getConnectionId: () => null }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies every field installSleepingRecordAccess reads without paneStartup.
  return partialSession as unknown as ConnectPanePtySession
}

function occupantAgent(): ReturnType<typeof resolveOpenTabOccupantAgent> {
  const state = useAppStore.getState()
  return resolveOpenTabOccupantAgent({
    tabId: TAB_ID,
    title: 'Terminal 1',
    defaultTitle: 'Terminal 1',
    layout: LAYOUT,
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    sleepingAgentSessionsByPaneKey: state.sleepingAgentSessionsByPaneKey,
    paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey
  })
}

it('a stale claude launch record neither replaces a codex process read nor outranks a completed codex hook', () => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ terminalLayoutsByTabId: { [TAB_ID]: LAYOUT } })
  const codexRead = {
    agent: 'codex',
    agentEvidence: 'process-read',
    shellForeground: false
  } as const
  useAppStore.getState().setPaneForegroundAgent(PANE_KEY, codexRead)
  const session = makeSession()
  installSleepingRecordAccess(session)

  session.registerEffectiveLaunchConfig(undefined, { launchAgent: 'claude' })
  expect(useAppStore.getState().paneForegroundAgentByPaneKey[PANE_KEY]).toEqual(codexRead)

  useAppStore.getState().setPaneForegroundAgent(PANE_KEY, {
    agent: 'claude',
    agentEvidence: 'launch-record',
    shellForeground: false
  })
  useAppStore
    .getState()
    .setAgentStatus(
      PANE_KEY,
      { state: 'done', prompt: 'done', agentType: 'codex' },
      undefined,
      { updatedAt: 2000, turnStartedAt: 1000 },
      { tabId: TAB_ID, worktreeId: WORKTREE_ID }
    )
  expect(occupantAgent()).toBe('codex')
})
