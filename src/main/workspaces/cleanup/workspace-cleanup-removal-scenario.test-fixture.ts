import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { removeWorktree } from '../../git/worktrees/removal/worktree-removal'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RemoveManagedWorktreeOptions } from '../../runtime/workspaces/catalog/runtime-worktree-selection'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { readMovedPtysFrom } from '#shared/terminal/pty/lifecycle/moved-pty-workspace'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { PtyProcessInfo } from '../../providers/pty/process-info'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { worktreePtyOwnership } from '../../providers/pty/worktree-ownership'
import type { SleepingAgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeId } from '../../../shared/worktree/id'
import type { RuntimeTerminalSummary } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalProcessInspection } from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

const tempDirs: string[] = []
const openDbs: { close: () => void }[] = []

export function disposeCleanupScenarios(): void {
  readMovedPtysFrom(() => [])
  setStructuredAgentSessionHost(null)
  while (openDbs.length > 0) {
    openDbs.pop()?.close()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
}

export function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function createRepoWithSquashedFeature(
  branch: string,
  withCommit: boolean
): {
  repo: Repo
  worktreeId: string
  worktreePath: string
  /** As Git lists it, like the path in the id. */
  gitWorktreePath: string
  prHead: string
} {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-cleanup-squash-')))
  tempDirs.push(root)
  const repoPath = join(root, 'repo')
  const worktreePath = join(root, 'wt')
  mkdirSync(repoPath, { recursive: true })
  git(repoPath, ['init', '-b', 'main'])
  git(repoPath, ['config', 'user.email', 'test@example.com'])
  git(repoPath, ['config', 'user.name', 'Test'])
  git(repoPath, ['config', 'maintenance.auto', 'false'])
  git(repoPath, ['config', 'gc.auto', '0'])
  writeFileSync(join(repoPath, 'file.txt'), 'base\n')
  git(repoPath, ['add', 'file.txt'])
  git(repoPath, ['commit', '-m', 'init'])
  git(repoPath, ['worktree', 'add', '-b', branch, worktreePath, 'main'])
  const gitWorktreePath = git(worktreePath, ['rev-parse', '--show-toplevel'])
  if (withCommit) {
    writeFileSync(join(worktreePath, 'file.txt'), 'branch change\n')
    git(worktreePath, ['add', 'file.txt'])
    git(worktreePath, ['commit', '-m', 'feature commit'])
  }
  const prHead = git(worktreePath, ['rev-parse', 'HEAD'])
  // Rewritten squash commit on main so pure Git ancestry/patch-id proof cannot prove merge.
  writeFileSync(join(repoPath, 'file.txt'), 'squashed and edited on main\n')
  git(repoPath, ['add', 'file.txt'])
  git(repoPath, ['commit', '-m', 'squash merge (#99)'])
  const repo: Repo = {
    id: `repo-${branch.replace(/\W+/g, '-')}`,
    path: repoPath,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 1,
    kind: 'git'
  }
  const worktreeId = composeWorktreeId(repo.id, gitWorktreePath)
  return { repo, worktreeId, worktreePath, gitWorktreePath, prHead }
}

export const NOW = 2_000_000_000_000
const OLD_ACTIVITY = NOW - 2 * 60 * 60 * 1000

const sqliteTime = (at: number): string => new Date(at).toISOString().replace('T', ' ').slice(0, 19)

function seedSettledBotWorker(
  db: OrchestrationDb,
  dispatchId: string,
  worktreeId: string,
  chat: { sessionId: string; releasedAt: number } | undefined
): void {
  db.db.prepare(`INSERT OR IGNORE INTO runs (id, objective) VALUES ('run-1', 'bot work')`).run()
  db.db
    .prepare(
      `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, status, origin_ref)
       VALUES (?, 'run-1', ?, ?, 'completed', 'bot-item:item-1')`
    )
    .run(dispatchId, `task-${dispatchId}`, `worker:${dispatchId}`)
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, agent_terminal_handle, effects)
       VALUES (?, 'succeeded', ?, ?, ?)`
    )
    .run(
      dispatchId,
      worktreeId,
      `worker:${dispatchId}`,
      JSON.stringify([{ kind: 'worktree', id: worktreeId, action: 'created_child' }])
    )
  db.db
    .prepare(
      `INSERT INTO worker_terminal_resources (
         id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle,
         ownership_state, release_state, created_at, process_incarnation, release_completed_at
       ) VALUES (?, ?, ?, ?, ?, 'released', 'released', ?, ?, ?)`
    )
    .run(
      `res-${dispatchId}`,
      dispatchId,
      dispatchId,
      worktreeId,
      `worker:${dispatchId}`,
      sqliteTime(OLD_ACTIVITY - 30_000),
      chat ? `structured:${chat.sessionId}` : null,
      chat ? sqliteTime(chat.releasedAt) : null
    )
}

export function makePR(overrides: Partial<PRInfo>): PRInfo {
  return {
    number: 99,
    title: 'Squash PR',
    state: 'merged',
    url: 'https://github.com/stablyai/orca/pull/99',
    checksStatus: 'success',
    updatedAt: '2026-04-01T00:00:00Z',
    mergeable: 'MERGEABLE',
    ...overrides
  }
}

/** One terminal pane in the workspace; each field is read live, on every cleanup read. */
export type CleanupScenarioTerminal = {
  paneKey: string
  inspect: () => TerminalProcessInspection
  agents: () => RuntimeWorktreePsSummary['agents']
}

export const OTHER_WORKSPACE = 'other::/elsewhere'

/** What is open in `OTHER_WORKSPACE`; `startedIn` is the workspace a terminal's id names. */
export type CleanupScenarioElsewhere = {
  tab?: { startupCwd?: string; startedIn?: string }
  /** A live terminal with no saved tab. */
  terminal?: { cwd: string }
  /** `unreadable`: the tab is on record, but this build can't read the chat. */
  chat?: { launchDirectory: string } | 'unreadable'
}

function sessionElsewhere({
  tab
}: CleanupScenarioElsewhere): Pick<
  WorkspaceSessionState,
  'tabsByWorktree' | 'terminalLayoutsByTabId'
> {
  if (!tab) {
    return { tabsByWorktree: {}, terminalLayoutsByTabId: {} }
  }
  const leafId = '22222222-2222-4222-8222-222222222222'
  const ptyId = tab.startedIn ? `${tab.startedIn}@@moved` : null
  return {
    tabsByWorktree: {
      [OTHER_WORKSPACE]: [
        {
          id: 'moved-tab',
          ptyId,
          worktreeId: OTHER_WORKSPACE,
          title: '',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 0,
          ...(tab.startupCwd ? { startupCwd: tab.startupCwd } : {})
        }
      ]
    },
    terminalLayoutsByTabId: {
      'moved-tab': {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ...(ptyId
          ? { ptyIdsByLeafId: { [leafId]: ptyId }, movedPtyIdsByLeafId: { [leafId]: ptyId } }
          : {})
      }
    }
  }
}

/** Reads `elsewhere` live, so a chat can move between two of cleanup's reads. */
function installChatHost(elsewhere: () => CleanupScenarioElsewhere): void {
  const fixture = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'moved-chat' }))
  const hasChat = () => elsewhere().chat !== undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup reads only these store methods of a chat host.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        listHeldSessionIds: () => (hasChat() ? ['moved-chat'] : []),
        isSessionTabVisible: () => typeof elsewhere().chat === 'object',
        isSessionInBackground: () => false,
        getSessionTabId: () => (hasChat() ? 'moved-tab' : null),
        workspaceChatStatus: () => 'unreadable',
        getRecord: () => {
          const { chat } = elsewhere()
          return typeof chat === 'object'
            ? {
                ...fixture,
                launchDirectory: chat.launchDirectory,
                location: { ...fixture.location, workspaceId: OTHER_WORKSPACE }
              }
            : null
        },
        listWorkspaceSessions: () => ({ sessionIds: [], hasUnreadable: false }),
        conversationsKeyedBy: () => []
      }
    }
  } as unknown as StructuredAgentSessionHost)
}

/** A real Git checkout through the real cleanup runner; the stubbed runtime removal runs
 * `beforePtyStop`, stops terminals, runs `afterPtyStop`, then lets Git delete, as the runtime does. */
export async function runCleanupScenario(args: {
  branch: string
  /** Null: the bot has no review and has committed nothing yet. */
  pr: PRInfo | null
  lastActivityAt?: number
  worktreeBaseRef?: string
  beforeRemove?: (removal: {
    worktreeId: string
    worktreePath: string
    runtime: OrcaRuntimeService
  }) => void
  terminals?: readonly CleanupScenarioTerminal[]
  /** Read live, like the terminal: what is open in another workspace. */
  elsewhere?: (checkout: {
    worktreeId: string
    worktreePath: string
    ptysStopped: boolean
  }) => CleanupScenarioElsewhere
  /** Read live, like the terminal: whether a window has the workspace open. */
  isActive?: () => boolean
  /** The bot's worker ran as this chat, released at this time. */
  releasedChat?: { sessionId: string; releasedAt: number }
  /** Goes through a whole run started this way; the clock must read `NOW`. */
  trigger?: 'hourly' | 'run-now'
  /** Such a run uses these rules instead of the defaults. */
  rules?: ReturnType<typeof getDefaultWorkspaceCleanupRules>
  /** Rows with no terminal, such as an open chat's. */
  agents?: RuntimeWorktreePsSummary['agents']
  /** A resume saved for an agent whose row and terminal a reboot dropped. */
  savedAgent?: Omit<SleepingAgentSessionRecord, 'worktreeId'>
}) {
  const {
    repo: baseRepo,
    worktreeId,
    worktreePath,
    gitWorktreePath,
    prHead
  } = createRepoWithSquashedFeature(args.branch, args.pr !== null)
  const repo: Repo = args.worktreeBaseRef
    ? { ...baseRepo, worktreeBaseRef: args.worktreeBaseRef }
    : baseRepo
  const db = new OrchestrationDb(':memory:')
  openDbs.push({ close: () => db.close() })
  seedSettledBotWorker(db, `disp-${args.branch}`, worktreeId, args.releasedChat)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides the summary fields exercised by cleanup.
  const summary = {
    workspaceKind: 'git',
    worktreeId,
    repoId: repo.id,
    displayName: args.branch,
    branch: `refs/heads/${args.branch}`,
    path: worktreePath,
    isMainWorktree: false,
    isPinned: false,
    isArchived: false,
    isActive: false,
    createdAt: (args.lastActivityAt ?? OLD_ACTIVITY) - 60_000,
    lastActivityAt: args.lastActivityAt ?? OLD_ACTIVITY,
    unverifiableTerminalCount: 0,
    agents: []
  } as unknown as RuntimeWorktreePsSummary
  let ptysStopped = false
  const elsewhere = () =>
    args.elsewhere?.({ worktreeId, worktreePath: gitWorktreePath, ptysStopped }) ?? {}
  if (args.elsewhere) {
    installChatHost(elsewhere)
  }
  readMovedPtysFrom(() => [sessionElsewhere(elsewhere())])
  const listProcesses: IPtyProvider['listProcesses'] = async (opts) => {
    const { tab, terminal } = elsewhere()
    const filed = { title: '', worktreeId: OTHER_WORKSPACE }
    const processes: PtyProcessInfo[] = [
      ...(tab?.startedIn ? [{ ...filed, id: `${tab.startedIn}@@moved`, cwd: '' }] : []),
      ...(terminal ? [{ ...filed, id: `${OTHER_WORKSPACE}@@live`, cwd: terminal.cwd }] : [])
    ]
    // As the daemon router does: a scoped list has only what the workspace owns now.
    return opts?.worktreeId ? processes.filter(worktreePtyOwnership(opts.worktreeId)) : processes
  }
  const prData = args.pr && { ...args.pr, headSha: args.pr.headSha ?? prHead }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [repo],
    ...(args.rules ? { getSettings: () => ({ workspaceCleanupPolicy: args.rules }) } : {}),
    getWorktreeMeta: () => undefined,
    getWorkspaceSession: () => ({
      ...getDefaultWorkspaceSession(),
      ...sessionElsewhere(elsewhere()),
      sleepingAgentSessionsByPaneKey: args.savedAgent
        ? { [args.savedAgent.paneKey]: { ...args.savedAgent, worktreeId } }
        : {}
    }),
    getGitHubCache: () => ({
      pr: { [`${repo.id}::${args.branch}`]: { data: prData, fetchedAt: NOW - 1_000 } },
      issue: {}
    })
  })
  const scenarioTerminals = args.terminals ?? []
  const terminalsByPtyId = new Map(
    scenarioTerminals.map((terminal, index) => [`${worktreeId}@@scenario-${index}`, terminal])
  )
  const terminals: RuntimeTerminalSummary[] = [...terminalsByPtyId].map(([ptyId, terminal]) => {
    const [tabId = '', leafId = ''] = terminal.paneKey.split(':')
    return {
      handle: ptyId,
      ptyId,
      worktreeId,
      worktreePath,
      branch: args.branch,
      tabId,
      leafId,
      title: null,
      connected: true,
      writable: true,
      lastOutputAt: null,
      preview: '',
      verdict: 'live'
    }
  })
  let capturedOptions: RemoveManagedWorktreeOptions | undefined
  const getWorktreePs = async () => ({
    truncated: false,
    worktrees: [
      {
        ...summary,
        isActive: args.isActive?.() ?? false,
        agents: [
          ...scenarioTerminals.flatMap((terminal) => terminal.agents()),
          ...(args.agents ?? [])
        ]
      }
    ]
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub exposes only cleanup host methods and delegates deletion to real removeWorktree.
  const runtime = {
    parts: {
      bots: {},
      host: {
        readStoreInstallationId: async () => undefined,
        getLocalProvider: () => ({
          listProcesses,
          inspectProcess: async (ptyId: string) => terminalsByPtyId.get(ptyId)?.inspect()
        })
      },
      orchestration: { getExistingOrchestrationDb: () => db },
      queries: {
        listTerminals: () =>
          Promise.resolve({ terminals, totalCount: terminals.length, truncated: false })
      },
      commands: {
        hostPRCache: null,
        listHostPRCacheWorktrees: async () => ({ worktrees: [], repos: [] })
      },
      events: {
        clientEvents: { on: () => () => {} },
        subscriptions: { register: () => {} },
        notifyWorkspaceCleanupRunFinished: () => {}
      },
      overview: { getWorktreePs },
      workspaces: {
        workspaceLifecycle: new WorkspaceLifecycleQueue(),
        removeManagedWorktree: async (
          _selector: string,
          options: RemoveManagedWorktreeOptions = {}
        ) => {
          capturedOptions = options
          args.beforeRemove?.({ worktreeId, worktreePath, runtime })
          await options.beforePtyStop?.()
          ptysStopped = true
          await options.afterPtyStop?.()
          return removeWorktree(
            repo.path,
            worktreePath,
            false,
            options.verifiedMergedBranch
              ? { verifiedMergedBranch: options.verifiedMergedBranch }
              : {}
          )
        }
      }
    },
    listConnectedClientSessions: () => []
  } as unknown as OrcaRuntimeService

  if (args.trigger) {
    const historyDirectory = mkdtempSync(join(tmpdir(), 'orca-cleanup-history-'))
    tempDirs.push(historyDirectory)
    const runner = new WorkspaceCleanupRunner({ runtime, store, historyDirectory })
    runner.start()
    try {
      const run = await runner['execute'](args.trigger)
      return { repo, worktreePath, prHead, capturedOptions, ptysStopped, outcome: run.rows[0]! }
    } finally {
      runner.stop()
    }
  }
  const [workspace] = await collectWorkspaceCleanupWorkspaces({
    store,
    runtime,
    globalRules: getDefaultWorkspaceCleanupRules(),
    now: NOW,
    readPairedFolderChildren: () => Promise.resolve({ complete: true, children: [] })
  })
  const [result] = await removeWorkspacesForCleanup({
    runtime,
    store,
    globalRules: getDefaultWorkspaceCleanupRules,
    now: () => NOW,
    removals: [{ workspace: workspace!, ref: workspace!.ref, reason: 'bot-workspace' }]
  })
  return { repo, worktreePath, prHead, capturedOptions, ptysStopped, outcome: result!.outcome }
}
