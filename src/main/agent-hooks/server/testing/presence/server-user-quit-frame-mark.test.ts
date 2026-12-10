import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { OrcaRuntimeService } from '../../../../runtime/orca-runtime'
import { agentHookRuntimeDeps } from '../../../runtime/agent-hook-runtime-deps'
import { projectRuntimeMobileSessionTabs } from '../../../../runtime/session-lifecycle/projection/runtime-mobile-session-projection'
import type { RuntimeMobileSessionTerminalTab } from '../../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { buildBody, LEAF_1, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const probe = vi.hoisted(() =>
  vi.fn(async (): Promise<'live' | 'unverifiable' | 'exited'> => 'live')
)
vi.mock('../../../../../shared/agent-status/process/agent-process-presence-probe', () => ({
  probeAgentProcessPresence: probe
}))

const WORKTREE_ID = 'repo-1::/workspace'
const TAB: RuntimeMobileSessionTerminalTab = {
  type: 'terminal',
  id: `tab-1::${LEAF_1}`,
  title: 'claude',
  isActive: true,
  parentTabId: 'tab-1',
  leafId: LEAF_1
}

/** A host with one Claude pane, bound to its hook server as the host binds it, that publishes the
 *  pane to paired clients through its own frame projection. */
class HostRuntime extends OrcaRuntimeService {
  constructor(server: AgentHookServer) {
    const deps = agentHookRuntimeDeps(server, { read: () => ({ kind: 'unobserved' }) }, () => ({}))
    super(null, undefined, {
      checkHookAgentPresence: deps.checkHookAgentPresence,
      retireAgentHookCompatibilityAuthority: deps.retireAgentHookCompatibilityAuthority,
      getPaneAgentIdentity: deps.getPaneAgentIdentity,
      getAgentProviderSessionRowsForPane: deps.getAgentProviderSessionRowsForPane,
      getAgentProviderSessionSnapshot: deps.getAgentProviderSessionSnapshot
    })
  }

  protected override collectAgentStatusPaneKeysForPty(): Set<string> {
    return new Set([PANE])
  }

  protected override retirePtyAgentLaunchAuthority(_ptyId: string, confirmedExit?: boolean): void {
    this.retireAgentHookCompatibilityAuthorityFn?.(PANE, { confirmedExit })
  }

  publishedStatus() {
    const frame = projectRuntimeMobileSessionTabs(
      {
        worktree: WORKTREE_ID,
        publicationEpoch: 'headless-1',
        snapshotVersion: 1,
        activeGroupId: null,
        activeTabId: TAB.id,
        activeTabType: 'terminal',
        tabs: [TAB]
      },
      this.getMobileSessionProjectionHost()
    )
    const tab = frame.tabs.find((candidate) => candidate.type === 'terminal')
    return tab?.type === 'terminal' ? tab.agentStatus : undefined
  }
}

// #9827: a paired client saves the conversations a host's panes show, and offers one back when
// the host lost its own state. A pane whose user quit must tell the client to forget it.
describe('a host frame of a pane whose agent ended', () => {
  let server: AgentHookServer
  let runtime: HostRuntime
  let userDataPath: string

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-user-quit-frame-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    probe.mockResolvedValue('live')
    server.setTerminalPaneLifecycle({
      retireSavedRecord: () => undefined,
      ownsProcess: () => true,
      isStopping: () => false,
      isReversibleStop: () => false,
      isPlaced: () => true
    })
    runtime = new HostRuntime(server)
    for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
      await postHookEvent(
        server,
        buildBody(
          { session_id: 'session-a', hook_event_name: event, source: 'startup', prompt: 'task' },
          {
            agentProcess: JSON.stringify({ pid: 4001, platform: process.platform, startTime: 'b' })
          }
        )
      )
    }
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
    probe.mockReset()
  })

  const agentExits = async (exitCode: number) => {
    probe.mockResolvedValue('exited')
    runtime.onPtyData('pty-1', `\x1b]133;D;${exitCode}\x07`, 1)
    for (let i = 0; i < 5; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  it('marks the session its user ended (Ctrl+D, exit 0)', async () => {
    expect(runtime.publishedStatus()).toMatchObject({ providerSession: { id: 'session-a' } })
    expect(runtime.publishedStatus()?.resumeRetired).toBeUndefined()

    await agentExits(0)

    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    expect(runtime.publishedStatus()).toMatchObject({
      providerSession: { id: 'session-a' },
      resumeRetired: true
    })
    // The user typed `claude` (the tab has no launch agent): the ended pane names no agent, so
    // clients match the mark by session alone.
    expect(runtime.publishedStatus()?.agentType).toBeUndefined()
  })

  it('leaves unmarked a session a signal ended', async () => {
    await agentExits(143)

    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    expect(runtime.publishedStatus()?.resumeRetired).toBeUndefined()
  })
})
