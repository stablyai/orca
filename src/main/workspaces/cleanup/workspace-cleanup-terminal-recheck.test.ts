import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStatusState } from '#shared/agent-status/contracts/agent-status-types'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { RuntimeWorktreeAgentRow } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { reportClientUnsavedEditors } from './workspace-cleanup-client-unsaved-editors'
import {
  disposeCleanupScenarios,
  git,
  makePR,
  NOW,
  OTHER_WORKSPACE,
  runCleanupScenario,
  type CleanupScenarioElsewhere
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

  it('keeps edits hidden from Git while removal is queued', async () => {
    const result = await runCleanupScenario({
      branch: 'bot/late-hidden-edit',
      pr: makePR({ state: 'merged' }),
      beforeRemove: ({ worktreePath }) => {
        git(worktreePath, ['update-index', '--skip-worktree', 'file.txt'])
        writeFileSync(join(worktreePath, 'file.txt'), 'local edit\n')
      }
    })
    expect(result).toMatchObject({
      outcome: { outcome: 'kept', keepCause: 'uncommitted-changes', keptOnRecheck: true },
      ptysStopped: false
    })
    expect(readFileSync(join(result.worktreePath, 'file.txt'), 'utf8')).toBe('local edit\n')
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

  it('keeps an idle worker checkout when its dispatch opens before terminal teardown', async () => {
    const result = await runCleanupScenario({
      branch: 'bot/late-dispatch',
      pr: makePR({ state: 'merged' }),
      beforeRemove: ({ worktreeId, runtime }) => {
        runtime.parts.orchestration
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

// Listed under another workspace, it still works in this checkout, where deleting would end its work.
describe('workspace cleanup of a checkout that a tab elsewhere works in', () => {
  type Checkout = { worktreeId: string; worktreePath: string }

  it.each<[string, (checkout: Checkout) => CleanupScenarioElsewhere, string]>([
    [
      'moved terminal',
      ({ worktreeId }) => ({ tab: { startedIn: worktreeId } }),
      'active-workspace'
    ],
    [
      'terminal moved twice, restarted in between',
      ({ worktreePath }) => ({ tab: { startupCwd: worktreePath, startedIn: 'second::/second' } }),
      'active-workspace'
    ],
    [
      'moved terminal whose process ended',
      ({ worktreePath }) => ({ tab: { startupCwd: join(worktreePath, 'sub') } }),
      'active-workspace'
    ],
    [
      'terminal with no saved tab',
      ({ worktreePath }) => ({ terminal: { cwd: worktreePath } }),
      'active-workspace'
    ],
    [
      'moved chat',
      ({ worktreePath }) => ({ chat: { launchDirectory: worktreePath } }),
      'active-workspace'
    ],
    ['chat it cannot read', () => ({ chat: 'unreadable' }), 'terminal-unknown']
  ])('keeps it for a %s', async (_name, elsewhere, keepCause) => {
    const result = await runCleanupScenario({
      branch: 'bot/work-elsewhere',
      pr: makePR({ state: 'merged' }),
      elsewhere
    })
    expect(result).toMatchObject({ outcome: { outcome: 'kept', keepCause }, ptysStopped: false })
    expect(existsSync(result.worktreePath)).toBe(true)
  })

  it.each([
    ['before its terminals stop', false],
    ['while its terminals stop', true]
  ])('keeps it when the chat moves away %s', async (_name, duringStops) => {
    let removing = false
    const result = await runCleanupScenario({
      branch: 'bot/moves-late',
      pr: makePR({ state: 'merged' }),
      beforeRemove: () => {
        removing = true
      },
      elsewhere: ({ worktreePath, ptysStopped }) =>
        (duringStops ? ptysStopped : removing) ? { chat: { launchDirectory: worktreePath } } : {}
    })
    expect(result).toMatchObject({
      outcome: { outcome: 'kept', keepCause: 'active-workspace', keptOnRecheck: true },
      ptysStopped: duringStops
    })
    expect(existsSync(result.worktreePath)).toBe(true)
  })

  it('removes it once the moved tab is closed, whatever else is open elsewhere', async () => {
    const result = await runCleanupScenario({
      branch: 'bot/closed-elsewhere',
      pr: makePR({ state: 'merged' }),
      elsewhere: ({ worktreePath }) => ({
        tab: { startupCwd: `${worktreePath}-2`, startedIn: OTHER_WORKSPACE },
        terminal: { cwd: '/elsewhere' },
        chat: { launchDirectory: '/elsewhere' }
      })
    })
    expect(result.outcome).toMatchObject({ outcome: 'removed' })
    expect(existsSync(result.worktreePath)).toBe(false)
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
