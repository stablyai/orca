import { afterEach, expect, it, vi } from 'vitest'
import {
  signalExplicitTerminalSelection,
  signalWorkspaceActivation
} from '@/lib/workspace/activation/workspace-activation-signal'
import {
  forgetWorktreeSleepIntent,
  hasWorktreeSleepIntent,
  markWorktreeSleepIntent
} from '@/lib/workspace/sleep/worktree-sleep-intent'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { createPanePtyBinding } from '../pane-pty-binding'
import { paneSessionStub as stub } from '../test-fixtures/pane-session-stub'
import { installHibernatedPaneWake } from './hibernated-pane-wake'
import { bindPanePtyExit } from './pane-pty-exit'

vi.mock('@/store', () => ({ useAppStore: { getState: () => storeState } }))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => storeState } }))
vi.mock('@/runtime/sync-runtime-graph/graph-sync-scheduler', () => ({
  scheduleRuntimeGraphSync: () => {}
}))
vi.mock('@/lib/agent-session/resume/sleeping-agent-pane-ownership', () => ({}))

const PTY = 'sleeping-pty'
const WORKTREE = 'repo::/worktree'
const TAB = 'target-tab'
const LEAF = '11111111-1111-4111-8111-111111111111'
const RECORD: SleepingAgentSessionRecord = {
  paneKey: `${TAB}:${LEAF}`,
  tabId: TAB,
  worktreeId: WORKTREE,
  agent: 'codex',
  providerSession: { key: 'session_id', id: 'synthetic' },
  prompt: '',
  state: 'done',
  origin: 'worktree-sleep',
  capturedAt: 1,
  updatedAt: 1
}
const storeState = {
  terminalLayoutsByTabId: {},
  ptyIdsByTabId: {},
  suppressedPtyExitIds: { [PTY]: true },
  retireAgentStatusProcess: () => {},
  clearPaneForegroundAgent: () => {}
}

afterEach(() => {
  signalWorkspaceActivation()
  forgetWorktreeSleepIntent(WORKTREE)
})

function mountSleepingPane(visible: boolean) {
  let ptyId: string | null = PTY
  const transport = { getPtyId: () => ptyId, isConnected: () => ptyId !== null }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the synthetic PTY replaces the transport and the process launch.
  const session = stub({
    transport,
    cacheKey: RECORD.paneKey,
    pane: stub({ id: 1, leafId: LEAF }),
    manager: stub(),
    agentCompletionCoordinator: stub(),
    ptySizeReassertion: stub(),
    deps: stub({
      tabId: TAB,
      worktreeId: WORKTREE,
      isVisibleRef: { current: visible },
      paneTransportsRef: { current: new Map([[1, transport]]) },
      isPtyShutdownPending: () => false,
      consumeSuppressedPtyExit: (id: string) => id === PTY
    }),
    disposed: false,
    runtimeEnvironmentId: null,
    processExitStateByPtyId: new Map(),
    getSleepingRecordForPane: () => ({ paneKey: RECORD.paneKey, record: RECORD })
  }) as ConnectPanePtySession
  installHibernatedPaneWake(session)
  bindPanePtyExit(session)
  const binding = createPanePtyBinding(session)
  const resume = vi.fn(async () => 'replacement-pty')
  session.wakeHibernatedAgentPane = resume
  return {
    resume,
    binding,
    exit() {
      ptyId = null
      session.onExit(PTY, 0)
    },
    reveal() {
      session.deps.isVisibleRef.current = true
      binding.noteVisibilityResume()
    }
  }
}

it.each(['already visible', 'revealed later', 'selected while hidden'] as const)(
  'holds a late exit during passive chat activation with the terminal %s',
  async (scenario) => {
    const pane = mountSleepingPane(scenario === 'already visible')
    markWorktreeSleepIntent(WORKTREE)
    signalWorkspaceActivation(WORKTREE)

    pane.exit()
    await Promise.resolve()
    expect(pane.resume).toHaveBeenCalledTimes(0)
    expect(hasWorktreeSleepIntent(WORKTREE)).toBe(true)

    if (scenario === 'revealed later') {
      pane.reveal()
      expect(pane.resume).toHaveBeenCalledTimes(0)
    }
    signalExplicitTerminalSelection(WORKTREE, 'sibling-tab')
    if (scenario === 'revealed later') {
      pane.reveal()
    }
    expect(pane.resume).toHaveBeenCalledTimes(0)

    signalExplicitTerminalSelection(WORKTREE, TAB)
    expect(pane.resume).toHaveBeenCalledTimes(1)
    signalExplicitTerminalSelection(WORKTREE, TAB)
    pane.reveal()
    expect(pane.resume).toHaveBeenCalledTimes(1)
  }
)

it('holds a late exit if the sibling was selected before the exit arrived', async () => {
  const pane = mountSleepingPane(true)
  signalWorkspaceActivation(WORKTREE)
  signalExplicitTerminalSelection(WORKTREE, 'sibling-tab')
  pane.exit()
  await Promise.resolve()
  expect(pane.resume).toHaveBeenCalledTimes(0)

  signalExplicitTerminalSelection(WORKTREE, TAB)
  expect(pane.resume).toHaveBeenCalledTimes(1)
})

it('honors the exact mobile wake requested while the old PTY is still exiting', async () => {
  const pane = mountSleepingPane(false)
  signalWorkspaceActivation(WORKTREE)
  expect(pane.binding.wakeHibernatedAgentIfArmed(new Set(), 'sibling-tab:1')).toBeNull()
  expect(pane.binding.wakeHibernatedAgentIfArmed(new Set(), RECORD.paneKey)).toBe(
    'repo::/worktree\u0000codex\u0000session_id\u0000synthetic'
  )
  expect(pane.resume).toHaveBeenCalledTimes(0)

  pane.exit()
  await Promise.resolve()
  expect(pane.resume).toHaveBeenCalledTimes(1)
  signalExplicitTerminalSelection(WORKTREE, TAB)
  expect(pane.resume).toHaveBeenCalledTimes(1)
})

it('resumes a visible hibernated pane after an ordinary exit sequence', async () => {
  const pane = mountSleepingPane(true)
  pane.exit()
  await Promise.resolve()
  pane.reveal()
  expect(pane.resume).toHaveBeenCalledTimes(1)
})

it('resumes an armed hibernated pane on reveal after ordinary workspace activation', async () => {
  const pane = mountSleepingPane(false)
  signalWorkspaceActivation(WORKTREE)
  pane.exit()
  await Promise.resolve()
  expect(pane.resume).toHaveBeenCalledTimes(0)

  signalWorkspaceActivation()
  expect(pane.resume).toHaveBeenCalledTimes(0)
  pane.reveal()
  expect(pane.resume).toHaveBeenCalledTimes(1)

  pane.reveal()
  signalExplicitTerminalSelection(WORKTREE, TAB)
  expect(pane.resume).toHaveBeenCalledTimes(1)
})
