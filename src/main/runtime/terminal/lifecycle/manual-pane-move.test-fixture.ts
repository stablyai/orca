import { claudeIdle65, codexIdle65 } from '../input/terminal-move-screen.test-fixture'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { join } from 'node:path'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  createRuntime,
  type MailboxNotificationHarness,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { SESSION_ID, seedReadyWorker } from './worker-in-place-replacement.test-fixture'

type MoveFixture = {
  agent: 'claude' | 'codex'
  runtime: MailboxNotificationHarness['runtime']
  store: NonNullable<MailboxNotificationHarness['runtime']['store']>
  pane: AutomaticSwitchTerminalPane & { session: { key: 'session_id'; id: string } }
  busy: boolean
  id: string | null
  launchConfig: SleepingAgentLaunchConfig
  terminal: AutomaticSwitchTerminalAdapter
}

export async function setupMove(
  db: OrchestrationDb,
  scenario: string,
  initial: string
): Promise<MoveFixture> {
  const agent = scenario === 'kept' || scenario === 'edited' ? 'codex' : 'claude'
  const { runtime } = await createRuntime(db, {
    launchAgent: agent,
    size: { cols: 100, rows: 30 },
    foregroundProcess: agent
  })
  const store = runtime['store']!
  withDurableRuntimeStore(Object.assign(store, { flushOrThrow: () => {} }))
  const busy = initial === 'working' || initial === 'needs-you'
  const id =
    scenario === 'ordinary'
      ? null
      : seedReadyWorker(db, { agent, presence: busy ? 'working' : 'resting' })
  if (!id) {
    runtime['_orchestrationDb'] = null
    runtime['orchestrationDbPath'] = () => join(temporaryDirectories[0], 'absent.db')
  }
  if (scenario === 'unholdable') {
    db.db.prepare('UPDATE worker_terminal_resources SET resume_session = NULL').run()
  }
  const pane = {
    agent,
    pty: runtime['ptysById'].get(PTY_ID)!,
    paneKey: PANE_KEY,
    session: { key: 'session_id', id: SESSION_ID }
  } as const
  const oldKey = PANE_KEY.replace(/^[^:]+/, 'prior-tab')
  const launchConfig = { agentEnv: {}, agentArgs: '--model opus --permission-mode plan' }
  if (scenario === 'failed create' || scenario === 'idle') {
    pane.pty.launchEvidence = undefined
    const layout = store.getWorkspaceSession!('local')
    store.setWorkspaceSession!(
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
    paneAccount: () => 'a',
    hostAccount: () => 'b',
    paneStillMoves: () => true
  }
  runtime.onPtyData(PTY_ID, `\x1b[2J\x1b[H\x1b[?25l${emptyComposer(agent).join('\r\n')}`, 1)
  await runtime['readCurrentTerminalWaitScreen'](PTY_ID)
  return { agent, runtime, store, pane, busy, id, launchConfig, terminal }
}

export function emptyComposer(agent: MoveFixture['agent']) {
  return agent === 'codex' ? codexIdle65 : claudeIdle65
}
