import { existsSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import type { AgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalProcessInspection } from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { RuntimeWorktreeAgentRow } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { reportClientUnsavedEditors } from './workspace-cleanup-client-unsaved-editors'
import {
  disposeCleanupScenarios,
  git,
  makePR,
  NOW,
  runCleanupScenario
} from './workspace-cleanup-removal-scenario.test-fixture'

installRealWorkerThreadChildProcesses()

afterEach(disposeCleanupScenarios)

const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
const PANE_KEY = 'tab-1:11111111-1111-4111-8111-111111111111'
const IDLE_SHELL: TerminalProcessInspection = { foregroundProcess: 'zsh', hasChildProcesses: false }
// An agent CLI keeps helper children whether it sits at its prompt or is mid-turn.
const CLAUDE: TerminalProcessInspection = { foregroundProcess: 'claude', hasChildProcesses: true }

function agentRow(
  state: AgentStatusState,
  stateStartedAt = NOW - 120 * MINUTE_MS,
  paneKey = PANE_KEY
): RuntimeWorktreeAgentRow {
  return {
    paneKey,
    parentPaneKey: null,
    state,
    agentType: 'claude',
    prompt: '',
    taskTitle: null,
    displayName: null,
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt,
    updatedAt: stateStartedAt
  }
}

/** The terminal reads `before` through cleanup's decision and `after` once removal has begun. */
async function runWithTerminalChange(
  branch: string,
  before: { inspection: TerminalProcessInspection; agent?: AgentStatusState },
  after: { inspection: TerminalProcessInspection; agent?: AgentStatusState }
) {
  let now = before
  const result = await runCleanupScenario({
    branch,
    pr: makePR({ state: 'merged' }),
    beforeRemove: () => {
      now = after
    },
    terminals: [
      {
        paneKey: PANE_KEY,
        inspect: () => now.inspection,
        agents: () => (now.agent ? [agentRow(now.agent)] : [])
      }
    ]
  })
  return {
    ...result,
    checkoutExists: existsSync(result.worktreePath),
    branchExists: git(result.repo.path, ['branch', '--list', branch]) !== ''
  }
}

describe('workspace cleanup terminal recheck at removal', () => {
  it('keeps a checkout whose agent starts a turn after the decision with the same process tree', async () => {
    const result = await runWithTerminalChange(
      'bot/agent-resumed',
      { inspection: CLAUDE, agent: 'done' },
      { inspection: CLAUDE, agent: 'working' }
    )
    expect(result).toMatchObject({
      outcome: { outcome: 'kept', keepCause: 'agent-running', keptOnRecheck: true },
      ptysStopped: false,
      checkoutExists: true,
      branchExists: true
    })
  })

  it('keeps a checkout whose shell starts a command after the decision', async () => {
    const result = await runWithTerminalChange(
      'bot/shell-resumed',
      { inspection: IDLE_SHELL },
      { inspection: { foregroundProcess: 'npm', hasChildProcesses: true } }
    )
    expect(result).toMatchObject({
      outcome: { outcome: 'kept', keepCause: 'terminal-running' },
      ptysStopped: false,
      checkoutExists: true,
      branchExists: true
    })
  })

  it('keeps a checkout whose terminal can no longer be verified', async () => {
    const result = await runWithTerminalChange(
      'bot/shell-unverifiable',
      { inspection: IDLE_SHELL },
      { inspection: { ...IDLE_SHELL, childProcessEvidence: 'unverifiable' } }
    )
    expect(result).toMatchObject({
      outcome: { outcome: 'kept', keepCause: 'terminal-unknown' },
      ptysStopped: false,
      checkoutExists: true,
      branchExists: true
    })
  })

  it('keeps a checkout the user opens after the decision', async () => {
    let active = false
    const result = await runCleanupScenario({
      branch: 'bot/opened',
      pr: makePR({ state: 'merged' }),
      beforeRemove: () => {
        active = true
      },
      isActive: () => active
    })
    expect(result).toMatchObject({
      outcome: { outcome: 'kept', keepCause: 'active-workspace', keptOnRecheck: true },
      ptysStopped: false
    })
    expect(existsSync(result.worktreePath)).toBe(true)
  })

  it('keeps a checkout whose editor gains unsaved changes after the decision', async () => {
    const result = await runCleanupScenario({
      branch: 'bot/unsaved-editor',
      pr: makePR({ state: 'merged' }),
      beforeRemove: ({ worktreeId, runtime }) => {
        reportClientUnsavedEditors(runtime, 'client-1', 'window-1', [worktreeId])
      }
    })
    expect(result).toMatchObject({
      outcome: { outcome: 'kept', keepCause: 'unsaved-editor-changes', keptOnRecheck: true },
      ptysStopped: false
    })
    expect(existsSync(result.worktreePath)).toBe(true)
  })

  it('stops inspecting at the first agent pane with no finished turn', async () => {
    let inspections = 0
    const agentPane = (paneKey: string) => ({
      paneKey,
      inspect: () => {
        inspections++
        return CLAUDE
      },
      agents: () => []
    })
    const result = await runCleanupScenario({
      branch: 'bot/agents-unproven',
      pr: makePR({ state: 'merged' }),
      terminals: [agentPane(PANE_KEY), agentPane('tab-2:22222222-2222-4222-8222-222222222222')]
    })
    expect(result).toMatchObject({
      outcome: { outcome: 'kept', keepCause: 'terminal-running', keptOnRecheck: true },
      ptysStopped: false
    })
    expect(inspections).toBe(1)
  })

  it('keeps an idle worker checkout when its dispatch opens before terminal teardown', async () => {
    const result = await runCleanupScenario({
      branch: 'bot/late-dispatch',
      pr: makePR({ state: 'merged' }),
      beforeRemove: ({ worktreeId, runtime }) => {
        runtime
          .getExistingOrchestrationDb()!
          .db.prepare(`INSERT INTO worker_dispatches (dispatch_id, state, worktree_id)
                    VALUES ('late-dispatch', 'ready', ?)`)
          .run(worktreeId)
      },
      terminals: [{ paneKey: PANE_KEY, inspect: () => CLAUDE, agents: () => [agentRow('done')] }]
    })
    expect(result).toMatchObject({
      outcome: { outcome: 'kept', keepCause: 'bot-work-active', keptOnRecheck: true },
      ptysStopped: false
    })
    expect(existsSync(result.worktreePath)).toBe(true)
  })

  it('still removes a checkout whose agent stays at its prompt', async () => {
    const result = await runWithTerminalChange(
      'bot/agent-idle',
      { inspection: CLAUDE, agent: 'done' },
      { inspection: CLAUDE, agent: 'done' }
    )
    expect(result).toMatchObject({
      outcome: { outcome: 'removed', reason: 'bot-workspace' },
      ptysStopped: true,
      checkoutExists: false,
      branchExists: false
    })
  })
})

describe('workspace cleanup of a bot workspace with no commits', () => {
  /** An agent at its prompt that ended its turn `idleMs` ago, or no terminal at all. */
  async function runUncommitted(
    branch: string,
    idleMs: number,
    options: { agentOpen: boolean; turnEndsBeforeStop?: boolean }
  ) {
    let turnEndedAt = NOW - idleMs
    const result = await runCleanupScenario({
      branch,
      pr: null,
      lastActivityAt: NOW - Math.max(idleMs, 2 * 60 * MINUTE_MS),
      beforeRemove: () => {
        if (options.turnEndsBeforeStop) {
          turnEndedAt = NOW - 1_000
        }
      },
      terminals: options.agentOpen
        ? [
            {
              paneKey: PANE_KEY,
              inspect: () => CLAUDE,
              agents: () => [agentRow('done', turnEndedAt)]
            }
          ]
        : []
    })
    return { ...result, checkoutExists: existsSync(result.worktreePath) }
  }

  it.each([
    ['6 minutes', 6 * MINUTE_MS],
    ['2 hours', 120 * MINUTE_MS],
    ['6 days', 6 * DAY_MS]
  ])('keeps it while its agent has waited %s for the user', async (label, idleMs) => {
    const result = await runUncommitted(`bot/waits-${label.replace(' ', '-')}`, idleMs, {
      agentOpen: true
    })
    expect(result).toMatchObject({
      outcome: { outcome: 'kept' },
      ptysStopped: false,
      checkoutExists: true
    })
  })

  it('removes it after 7 idle days', async () => {
    const result = await runUncommitted('bot/idle-week', 8 * DAY_MS, { agentOpen: true })
    expect(result).toMatchObject({ outcome: { outcome: 'removed' }, checkoutExists: false })
  })

  it('removes it after the grace period when no agent is open', async () => {
    const result = await runUncommitted('bot/no-agent', 120 * MINUTE_MS, { agentOpen: false })
    expect(result).toMatchObject({ outcome: { outcome: 'removed' }, checkoutExists: false })
  })

  it.each([
    ['2 hours', 120 * MINUTE_MS, 'kept'],
    ['8 days', 8 * DAY_MS, 'removed']
  ])(
    'judges an agent a reboot left with only its saved resume by its last turn, %s ago',
    async (label, idleMs, outcome) => {
      const result = await runCleanupScenario({
        branch: `bot/saved-${label.replace(' ', '-')}`,
        pr: null,
        lastActivityAt: NOW - idleMs,
        savedAgent: {
          paneKey: PANE_KEY,
          agent: 'claude',
          providerSession: { key: 'session_id', id: 'session-a' },
          prompt: '',
          state: 'waiting',
          origin: 'quit',
          updatedAt: NOW - idleMs,
          capturedAt: NOW - 1_000
        }
      })
      expect(result.outcome.outcome).toBe(outcome)
      expect(existsSync(result.worktreePath)).toBe(outcome === 'kept')
    }
  )

  it.each([
    ['removes it when its released chat worker only rests', 'rests', -MINUTE_MS, 'removed'],
    ['keeps it when the user continued the released chat', 'continued', MINUTE_MS, 'kept']
  ])('%s', async (_name, branch, turnAfterReleaseMs, outcome) => {
    const releasedAt = NOW - 120 * MINUTE_MS
    const result = await runCleanupScenario({
      branch: `bot/released-${branch}`,
      pr: null,
      releasedChat: { sessionId: 'chat-1', releasedAt },
      agents: [agentRow('done', releasedAt + turnAfterReleaseMs, chatPaneKey('chat-1'))]
    })
    expect(result.outcome.outcome).toBe(outcome)
    expect(existsSync(result.worktreePath)).toBe(outcome === 'kept')
  })

  it('keeps it when a turn ends between the decision and stopping its terminal', async () => {
    const result = await runUncommitted('bot/turn-ends', 8 * DAY_MS, {
      agentOpen: true,
      turnEndsBeforeStop: true
    })
    expect(result).toMatchObject({
      outcome: { outcome: 'kept', keepCause: 'recently-active', keptOnRecheck: true },
      ptysStopped: false,
      checkoutExists: true
    })
  })
})
