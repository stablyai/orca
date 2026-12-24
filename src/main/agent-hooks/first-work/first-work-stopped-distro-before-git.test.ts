import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BranchAutoRenameAttemptEvent } from '../../../shared/worktree/branch-auto-rename-attempt'
import {
  installFirstWorkAttemptNotifier,
  resetFirstWorkBranchRenameState
} from './first-work-rename-attempts'
import { maybeAutoRenameWorkspaceOnFirstStructuredTurn } from './first-work-structured-session-rename'
import type { FirstWorkRetryDeps } from './first-work-rename-retry'

const h = vi.hoisted(() => {
  const state: { stopped: boolean; gitExecs: number; probes: number; generations: number } = {
    stopped: false,
    gitExecs: 0,
    probes: 0,
    generations: 0
  }
  return state
})

// A stopped distro: any wsl.exe or 9P touch would boot it, so the attempt must ask first.
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  blockedWslDistroForPath: async () => (h.stopped ? { distro: 'Ubuntu', state: 'stopped' } : null)
}))
vi.mock('../../git/command-runner/process-capture/exec-file-capture', () => ({
  execFileCapture: async (_binary: string, args: string[]) => {
    h.gitExecs++
    return { stdout: args.includes('symbolic-ref') ? 'refs/heads/nautilus\n' : '', stderr: '' }
  },
  execFileCaptureToTermination: () => Promise.reject(new Error('unused'))
}))
vi.mock('../../git/command-runner/host-routing/git-command-resolution', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pendingWslDirectGitReadEnvironment: () => null,
  resolveGitCommand: (args: string[], options: { cwd: string }) => ({
    binary: 'git',
    args,
    cwd: options.cwd,
    wsl: null,
    wslMode: null
  }),
  resolveGitCommandAsync: async (args: string[], options: { cwd: string }) => ({
    binary: 'git',
    args,
    cwd: options.cwd,
    wsl: null,
    wslMode: null
  })
}))
vi.mock('../../git/worktrees/checkout/branch-rename', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  probeBranchUpstream: async () => {
    h.probes++
    return { outcome: 'no-upstream' }
  }
}))
vi.mock('../../text-generation/commit-message-text-generation', () => ({
  resolveCommitMessageSettings: () => ({ ok: true, params: { agentId: 'claude' } }),
  generateBranchNameFromContext: async () => {
    h.generations++
    return { success: false, canceled: true, error: 'x' }
  }
}))

const BRANCH_ID = 'repo-1::/orca-test/worktrees/nautilus'
const FOLDER_ID = 'folder:folder-1'

const deps: FirstWorkRetryDeps = {
  readIncarnation: () => 'incarnation-1',
  getSettings: () => ({ autoRenameBranchFromWork: true, branchPrefix: 'none' }),
  getRepo: () => ({
    id: 'repo-1',
    path: '/orca-test/repo',
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 0,
    connectionId: null
  }),
  getAgentEnvResolvers: () => undefined,
  getGenerationRuntime: () => ({ kind: 'wsl', distro: 'Ubuntu' }),
  getCurrentDisplayName: () => undefined,
  canRenameOrcaCreatedBranch: () => true,
  setDisplayName: () => {},
  getTaskFolder: () => undefined,
  setTaskFolderMembers: () => {},
  setRenameError: () => {},
  isPendingFirstAgentMessageRename: (id) => id === FOLDER_ID,
  getFolderWorkspacePath: (id) => (id === FOLDER_ID ? '/orca-test/notes' : undefined),
  resolveWorktreeIdForTab: () => undefined,
  onRenamed: () => {},
  getWorkspaceCreatedAt: () => undefined,
  getBaseRef: () => undefined,
  nativeReads: () => ({
    listSessions: async () => ({ sessionIds: [], hasUnreadable: false }),
    readFirst: async () => ({ kind: 'none' })
  })
}

const events: BranchAutoRenameAttemptEvent[] = []

async function workingTurn(id: string): Promise<unknown> {
  await maybeAutoRenameWorkspaceOnFirstStructuredTurn(
    {
      sessionId: 'session-1',
      workspaceId: id,
      agent: 'claude',
      status: 'working',
      latestPrompt: 'fix the login bug',
      updatedAt: 0
    },
    { replay: false },
    deps
  )
  const finished = events.find((event) => event.phase === 'finished')
  return finished && 'outcome' in finished ? finished.outcome : undefined
}

beforeEach(() => {
  vi.stubEnv('ORCA_GIT_ADMISSION_DISABLED', '1')
  resetFirstWorkBranchRenameState()
  Object.assign(h, { stopped: false, gitExecs: 0, probes: 0, generations: 0 })
  events.length = 0
  installFirstWorkAttemptNotifier((event) => events.push(event))
})

describe.each([
  ['branch rename', BRANCH_ID],
  ['folder title rename', FOLDER_ID]
])('a working event while the WSL distro is stopped: %s', (_name, id) => {
  it('defers before any Git read or generation, so nothing boots the distro', async () => {
    h.stopped = true

    expect(await workingTurn(id)).toEqual({ kind: 'deferred', reason: 'interrupted' })
    expect(h.gitExecs + h.probes).toBe(0)
    expect(h.generations).toBe(0)
  })

  it('reads Git and generates once the distro is running', async () => {
    await workingTurn(id)

    expect(h.generations).toBe(1)
  })
})
