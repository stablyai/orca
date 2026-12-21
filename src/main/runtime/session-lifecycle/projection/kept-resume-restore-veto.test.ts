import { describe, expect, it } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { paneAgentIdentity } from '../../../agent-hooks/server/pane-agent-identity'
import { OrcaRuntimeService } from '../../orca-runtime'

const WORKTREE_ID = 'repo-1::/workspace'
const TAB_ID = '11111111-1111-4111-8111-111111111111'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

const record: SleepingAgentSessionRecord = {
  paneKey: PANE_KEY,
  tabId: TAB_ID,
  worktreeId: WORKTREE_ID,
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'session-a' },
  prompt: 'task',
  state: 'working',
  origin: 'live',
  capturedAt: 1,
  updatedAt: 1
}

const tab: RuntimeMobileSessionTerminalTab = {
  type: 'terminal',
  id: `${TAB_ID}::${LEAF_ID}`,
  title: 'claude',
  isActive: true,
  parentTabId: TAB_ID,
  leafId: LEAF_ID
}

/** A restored pane whose host recorded its agent's exit, kept or not; everything past the
 *  restore veto answers yes, so the veto alone decides. */
class RestoringRuntime extends OrcaRuntimeService {
  constructor(exitKeptResume: boolean) {
    super(null, undefined, {
      getPaneAgentIdentity: (paneKey, savedRecord) =>
        paneAgentIdentity({
          paneKey,
          savedRecord: savedRecord ?? record,
          worktreeId: WORKTREE_ID,
          exitedAt: 2,
          exitKeptResume
        })
    })
    Object.assign(this, {
      getWorkspaceSessionForWorktree: (): Partial<WorkspaceSessionState> => ({
        sleepingAgentSessionsByPaneKey: { [PANE_KEY]: record }
      }),
      resolveTerminalWorkspaceLaunchScope: async () => ({ id: WORKTREE_ID, connectionId: null })
    })
  }

  protected override async isProviderSessionLiveInAnotherPane(): Promise<boolean> {
    return false
  }

  protected override resolveMobileSessionResumeCommand() {
    return { command: 'claude --resume session-a', resumeProviderSession: record.providerSession }
  }

  restore() {
    return this.resolvePaneOwnedResumeStartup(WORKTREE_ID, tab)
  }
}

// A host power-off signals the agent before the host goes (#9827): its pane must come back with
// its conversation, while one its user quit comes back as a shell.
describe('restoring a pane whose agent ended', () => {
  it('resumes the conversation when no user ended it', async () => {
    const startup = await new RestoringRuntime(true).restore()
    expect(startup).toMatchObject({ command: 'claude --resume session-a' })
  })

  it('opens a plain shell when its user quit', async () => {
    expect(await new RestoringRuntime(false).restore()).toEqual({})
  })
})
