import { expect, it } from 'vitest'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  endLaunch,
  endedLaunchConfig,
  recordFreshLaunch,
  retireLaunch,
  type PtyLaunchFacts
} from '../../../terminal/launch/launch-evidence'
import { OrchestrationDb } from '../orchestration-db'
import { readWorkerResumeSession, recordWorkerResumeSession } from './worker-follow-up-lineage'

function endedLaunch(agent: TuiAgent, agentArgs: string): PtyLaunchFacts {
  const pty: PtyLaunchFacts = { incarnationId: null }
  recordFreshLaunch(pty, { agent, token: 'token', config: { agentArgs, agentEnv: {} } })
  endLaunch(pty)
  endLaunch(pty)
  return pty
}

function workerTerminal(ownership: 'owned' | 'external') {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'work',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.createTask({ runId: run.id, spec: 'work' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 9,
    taskId: task.id,
    startOptions: { topology: 'current' }
  })
  const { id } = db.createWorkerTerminalResourceStatement({
    dispatchId: dispatch.id,
    worktreeId: 'repo::/worktree',
    terminalHandle: 'term_worker',
    paneKey: 'tab_worker:pane_worker',
    processIncarnation: 'process_worker',
    ownership
  })
  return {
    /** The recipe a reopen would replay after `agent` reported this conversation. */
    report(pty: PtyLaunchFacts, agent: TuiAgent, conversation: string) {
      const endedConfig = endedLaunchConfig(pty, agent)
      recordWorkerResumeSession(db, id, {
        paneKey: 'tab_worker:pane_worker',
        processIncarnation: 'process_worker',
        connectionId: null,
        agent,
        providerSession: {
          key: agent === 'grok' ? 'session_id' : 'conversation_id',
          id: conversation
        },
        ...(endedConfig ? { endedLaunchConfig: endedConfig } : {}),
        observedAt: 1
      })
      return readWorkerResumeSession(db.getWorkerTerminalResource(id))?.launchConfig?.agentArgs
    }
  }
}

it.each([
  ['antigravity', '--dangerously-skip-permissions'],
  ['grok', '--permission-mode bypassPermissions']
] as const)(
  'keeps the %s launch arguments when its launch ended before its conversation was saved',
  (agent, args) => {
    const worker = workerTerminal('owned')
    const pty = endedLaunch(agent, args)

    expect(worker.report(pty, agent, 'launched')).toBe(args)
    expect(worker.report(pty, agent, 'launched')).toBe(args)
    // A later conversation can be an agent the user typed.
    expect(worker.report(pty, agent, 'typed')).toBeUndefined()
  }
)

it('never gives an ended recipe to a terminal the user owns or to another process', () => {
  const pty = endedLaunch('antigravity', '--dangerously-skip-permissions')
  expect(workerTerminal('external').report(pty, 'antigravity', 'typed')).toBeUndefined()

  retireLaunch(pty)
  expect(workerTerminal('owned').report(pty, 'antigravity', 'typed')).toBeUndefined()
})
