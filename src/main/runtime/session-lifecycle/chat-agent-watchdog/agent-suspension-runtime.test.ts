import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const PTY = 'pty-terminal-view'
const LEAF = '11111111-1111-4111-8111-111111111111'
let runtime: OrcaRuntimeService | null = null

afterEach(async () => {
  await runtime?.onPtyExit(PTY, 0)
  runtime = null
})

// An agent in terminal view is no chat pane the watchdog follows; its Ctrl+Z must still hold its session.
it('reports a Ctrl+Z stopped agent in terminal view as suspended and refuses to resume it', async () => {
  const host = new OrcaRuntimeService(partialRuntimeStore({}))
  runtime = host
  host.attachWindow(1)
  await host.syncWindowGraph(1, {
    tabs: [
      {
        tabId: 'tab-1',
        worktreeId: 'repo::/wt',
        title: 'Terminal 1',
        activeLeafId: LEAF,
        layout: { type: 'leaf', leafId: LEAF }
      }
    ],
    leaves: [
      {
        tabId: 'tab-1',
        worktreeId: 'repo::/wt',
        leafId: LEAF,
        paneRuntimeId: 1,
        ptyId: PTY,
        paneTitle: null,
        title: 'Terminal 1'
      }
    ]
  })
  registerBoundPty(host, PTY, 'repo::/wt', null, {
    tabId: 'tab-1',
    leafId: LEAF,
    terminalHandle: 'term_1',
    incarnationId: 'inc-1',
    agentLaunchAuthority: { launchToken: 'tok-1', launchAgent: 'claude' }
  })
  host.onPtyData(PTY, '\x1b]133;C\x07', 1)
  // 128 + SIGTSTP: the shell reports the stopped job as the command's finish.
  host.onPtyData(PTY, '\x1b]133;D;148\x07', 2)
  const handle = host.getTerminalHandleForPaneKey(makePaneKey('tab-1', LEAF))
  if (!handle) {
    throw new Error('the pane has no terminal handle')
  }
  await vi.waitFor(async () =>
    expect((await host.getTerminalAgentStatus(handle)).suspended).toBe(true)
  )
  await expect(
    host.restartPaneAgentOnHost(handle, {
      mode: 'resume',
      agent: 'claude',
      sessionId: 'session-1',
      transcriptPath: null
    })
  ).resolves.toEqual({ ok: false, reason: 'suspended' })
})
