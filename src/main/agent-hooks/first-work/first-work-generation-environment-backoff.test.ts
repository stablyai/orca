import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerationTargetPreparation } from './first-work-generation-target'
import { isFirstWorkGenerationBackingOff } from './first-work-generation-backoff'
import {
  installFirstWorkAttemptNotifier,
  resetFirstWorkBranchRenameState
} from './first-work-rename-attempts'
import type { BranchAutoRenameAttemptEvent } from '../../../shared/worktree/branch-auto-rename-attempt'
import { maybeAutoRenameWorkspaceOnFirstStructuredTurn } from './first-work-structured-session-rename'
import { retryFirstWorkRename, type FirstWorkRetryDeps } from './first-work-rename-retry'

const h = vi.hoisted(() => {
  const state: { preparation: GenerationTargetPreparation; generations: number } = {
    preparation: { kind: 'env-failed' },
    generations: 0
  }
  return state
})

// The child-process seam only: the real git runner and resolver run above it.
vi.mock('../../git/command-runner/process-capture/exec-file-capture', () => ({
  execFileCapture: async (_binary: string, args: string[]) => ({
    stdout: args.includes('symbolic-ref') ? 'refs/heads/nautilus\n' : '',
    stderr: ''
  }),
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
  probeBranchUpstream: async () => ({ outcome: 'no-upstream' })
}))
vi.mock('../../text-generation/commit-message-text-generation', () => ({
  resolveCommitMessageSettings: () => ({ ok: true, params: { agentId: 'claude' } }),
  generateBranchNameFromContext: async () => {
    h.generations++
    return { success: false, canceled: true, error: 'x' }
  }
}))
vi.mock('./first-work-generation-target', () => ({
  stoppedGenerationDistro: async () => null,
  prepareGenerationTarget: async () => h.preparation
}))

const ID = 'repo-1::/orca-test/worktrees/nautilus'
const FOLDER_ID = 'folder:folder-1'
const renameErrors: (string | null)[] = []
const INCARNATION = 'incarnation-1'

const deps: FirstWorkRetryDeps = {
  readIncarnation: () => INCARNATION,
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
  getGenerationRuntime: () => ({ kind: 'host' }),
  getCurrentDisplayName: () => undefined,
  canRenameOrcaCreatedBranch: () => true,
  setDisplayName: () => {},
  getTaskFolder: () => undefined,
  setTaskFolderMembers: () => {},
  setRenameError: (_id, error) => {
    renameErrors.push(error)
  },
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

async function workingTurn(id = ID): Promise<unknown> {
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
  h.generations = 0
  events.length = 0
  renameErrors.length = 0
  installFirstWorkAttemptNotifier((event) => events.push(event))
})

describe.each([
  ['branch rename', ID],
  ['folder title rename', FOLDER_ID]
])('first-work generation environment: %s', (_name, id) => {
  it('backs off after the environment setup fails, so later working events do not re-run it', async () => {
    h.preparation = { kind: 'env-failed' }
    const outcome = await workingTurn(id)

    expect(outcome).toEqual({ kind: 'failed' })
    expect(isFirstWorkGenerationBackingOff(id, INCARNATION)).toBe(true)
  })

  it('defers without generating or backing off when the WSL distro has stopped', async () => {
    h.preparation = { kind: 'wsl-stopped', distro: 'Ubuntu' }
    const outcome = await workingTurn(id)

    expect(outcome).toEqual({ kind: 'deferred', reason: 'interrupted' })
    expect(h.generations).toBe(0)
    expect(isFirstWorkGenerationBackingOff(id, INCARNATION)).toBe(false)
  })

  it('reports a runtime needing repair and backs off; Try again reports it too', async () => {
    h.preparation = { kind: 'runtime-repair', error: 'The runtime needs repair' }
    expect(await workingTurn(id)).toEqual({ kind: 'failed' })
    expect(isFirstWorkGenerationBackingOff(id, INCARNATION)).toBe(true)

    renameErrors.length = 0
    // Try again names from the chat's first message.
    const retried = await retryFirstWorkRename(id, {
      ...deps,
      getWorkspaceCreatedAt: () => 0,
      nativeReads: () => ({
        listSessions: async () => ({ sessionIds: ['session-1'], hasUnreadable: false }),
        readFirst: async () => ({ kind: 'found', prompt: 'fix it', submittedAt: 1, sequence: 1 })
      })
    })

    expect(retried.outcome).toEqual({ kind: 'failed' })
    expect(renameErrors).toContain('The runtime needs repair')
    expect(h.generations).toBe(0)
  })
})
