import { reattachDispatchConsumer } from '../../orchestration/db/root-dispatch-test-fixture'
import { registerBoundPty } from '../layout/bind-first-pane.test-fixture'
import { vi } from 'vitest'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { join } from 'node:path'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  createRuntime,
  type MailboxNotificationHarness,
  PANE_KEY,
  TAB_ID,
  LEAF_ID,
  SECOND_TAB_ID,
  WORKTREE_ID,
  PTY_ID,
  temporaryDirectories
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { SESSION_ID, seedReadyWorker } from './worker-in-place-replacement.test-fixture'

type MoveFixture = {
  agent: 'claude' | 'codex'
  runtime: MailboxNotificationHarness['runtime']
  store: NonNullable<MailboxNotificationHarness['runtime']['parts']['host']['store']>
  pane: AutomaticSwitchTerminalPane & { session: { key: 'session_id'; id: string } }
  busy: boolean
  id: string | null
  launchConfig: SleepingAgentLaunchConfig
  terminal: AutomaticSwitchTerminalAdapter
  commands: (string | undefined)[]
  dragged: string
}

export async function setupMove(
  db: OrchestrationDb,
  scenario: string,
  initial: string
): Promise<MoveFixture> {
  const agent = scenario === 'kept' ? 'codex' : 'claude'
  const { runtime } = await createRuntime(db, {
    launchAgent: agent,
    size: { cols: 100, rows: 30 },
    foregroundProcess: agent
  })
  const store = runtime.parts.host.store!
  withDurableRuntimeStore(store)
  const { sessionSnapshots } = store.parts
  sessionSnapshots.editSleepingAgentSession = (key, edit, hostId) => {
    const layout = store.getWorkspaceSession(hostId ?? undefined)
    const { [key]: saved, ...others } = layout.sleepingAgentSessionsByPaneKey ?? {}
    const next = saved && edit(saved)
    if (next !== undefined) {
      sessionSnapshots.setWorkspaceSession(
        { ...layout, sleepingAgentSessionsByPaneKey: next ? { ...others, [key]: next } : others },
        hostId ?? undefined
      )
    }
    return null
  }
  const busy = initial === 'working' || initial === 'needs-you'
  const id = ['ordinary', 'failed create'].includes(scenario)
    ? null
    : seedReadyWorker(db, { agent, presence: busy ? 'working' : 'resting' })
  if (!id) {
    runtime.parts.orchestration.orchestrationDatabase.current = null
    runtime.parts.orchestration.orchestrationDbPath = () =>
      join(temporaryDirectories[0], 'absent.db')
  }
  if (scenario === 'unholdable') {
    db.db.prepare('UPDATE worker_terminal_resources SET resume_session = NULL').run()
  }
  const pane = {
    agent,
    pty: runtime.parts.records.ptysById.get(PTY_ID)!,
    paneKey: PANE_KEY,
    session: { key: 'session_id', id: SESSION_ID }
  } as const
  const oldKey = PANE_KEY.replace(/^[^:]+/, 'prior-tab')
  const launchConfig = { agentEnv: {}, agentArgs: '--model opus --permission-mode plan' }
  if (['failed create', 'idle', 'drag', 'stop failed'].includes(scenario)) {
    pane.pty.launchEvidence = undefined
    const layout = store.getWorkspaceSession('local')
    store.parts.sessionSnapshots.setWorkspaceSession(
      {
        ...layout,
        sleepingAgentSessionsByPaneKey: {
          [oldKey]: {
            paneKey: oldKey,
            worktreeId: pane.pty.worktreeId,
            agent,
            providerSession: pane.session,
            launchConfig,
            origin: 'live',
            state: 'done',
            prompt: '',
            connectionId: null,
            capturedAt: 1,
            updatedAt: 1
          }
        }
      },
      'local'
    )
  }
  const terminal = {
    agents: [agent] as const,
    resumes: true,
    panes: async () => [pane],
    paneForKey: () => pane,
    sessionRowPaneKeys: () => (scenario === 'idle' ? [oldKey] : []),
    continueBeforePaste: agent === 'codex' ? async () => '\x1b' : undefined,
    paneAccount: () => 'a',
    hostAccount: () => 'b',
    paneStillMoves: () => true
  }
  const controller = runtime.parts.ptyHost.ptyController!
  const commands: (string | undefined)[] = []
  controller.spawn = async (opts) => {
    commands.push(opts.command)
    if (scenario.startsWith('reassigned')) {
      await Promise.resolve()
      if (scenario === 'reassigned after commit') {
        opts.onPtySpawnCommitted?.()
      }
      reattachDispatchConsumer(db, {
        dispatchId: id!,
        paneKey: PANE_KEY,
        processIncarnation: 'other:inc'
      })
      if ('assertManualResume' in opts && typeof opts.assertManualResume === 'function') {
        opts.assertManualResume()
      }
    }
    if (scenario === 'failed create' && commands.length === 1) {
      throw new Error(
        'Daemon failed to spawn shell "/bin/zsh" with cwd "/tmp/mailbox": posix_spawnp failed.'
      )
    }
    registerBoundPty(runtime, 'new', WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'inc',
      agentLaunchAuthority: { launchToken: 'launch-new', launchAgent: agent }
    })
    if (scenario === 'late bind') {
      vi.setSystemTime(1_800_000_005_000)
    }
    runtime.restartResume.observePaneAgents([{ paneKey: PANE_KEY, sessionId: SESSION_ID }])
    return {
      id: 'new',
      incarnationId: 'inc',
      launchAgent: agent,
      launchToken: opts.launchToken,
      launchConfig: opts.launchConfig,
      resumeProviderSession:
        scenario === 'wrong session' ? { ...pane.session, id: 'other' } : opts.resumeProviderSession
    }
  }
  const dragged = `${SECOND_TAB_ID}:${LEAF_ID}`
  if (scenario === 'drag') {
    controller.claimStablePaneCreate = () => {
      const layout = store.getWorkspaceSession('local')
      const record = layout.sleepingAgentSessionsByPaneKey![PANE_KEY]
      store.parts.sessionSnapshots.setWorkspaceSession(
        {
          ...layout,
          sleepingAgentSessionsByPaneKey: {
            [dragged]: { ...record, paneKey: dragged, tabId: SECOND_TAB_ID }
          },
          terminalLayoutsByTabId: { [SECOND_TAB_ID]: layout.terminalLayoutsByTabId[TAB_ID] },
          tabsByWorktree: {
            [WORKTREE_ID]: [{ ...layout.tabsByWorktree[WORKTREE_ID][0], id: SECOND_TAB_ID }]
          }
        },
        'local'
      )
      return () => {}
    }
  }
  return { agent, runtime, store, pane, busy, id, launchConfig, terminal, commands, dragged }
}
