import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isWslUserActFor } from '../../wsl/discovery/wsl-user-act-scope'
import { resetFirstWorkBranchRenameState } from './first-work-rename-attempts'
import { retryFirstWorkRename, type FirstWorkRetryDeps } from './first-work-rename-retry'

const h = vi.hoisted(() => {
  const state: { userActAtPreparation: boolean[]; debianAct: boolean[] } = {
    userActAtPreparation: [],
    debianAct: []
  }
  return state
})

vi.mock('../../text-generation/commit-message-text-generation', () => ({
  resolveCommitMessageSettings: () => ({ ok: true, params: { agentId: 'claude' } }),
  generateBranchNameFromContext: async () => ({ success: false, canceled: true, error: 'x' })
}))
// Records whether the generation setup, where the distro gate runs, sees the click's user act.
vi.mock('./first-work-generation-target', () => ({
  stoppedGenerationDistro: async () => null,
  prepareGenerationTarget: async () => {
    h.userActAtPreparation.push(isWslUserActFor('Ubuntu'))
    h.debianAct.push(isWslUserActFor('Debian'))
    return { kind: 'wsl-stopped', distro: 'Ubuntu' }
  }
}))

const ID = 'folder:folder-1'
const originalPlatform = process.platform

const deps: FirstWorkRetryDeps = {
  readIncarnation: () => 'incarnation-1',
  getSettings: () => ({ autoRenameBranchFromWork: true, branchPrefix: 'none' }),
  getRepo: () => undefined,
  getAgentEnvResolvers: () => undefined,
  getGenerationRuntime: () => ({ kind: 'wsl', distro: 'Ubuntu' }),
  getCurrentDisplayName: () => undefined,
  canRenameOrcaCreatedBranch: () => true,
  setDisplayName: () => {},
  getTaskFolder: () => undefined,
  setTaskFolderMembers: () => {},
  setRenameError: () => {},
  resolveWorktreeIdForTab: () => undefined,
  onRenamed: () => {},
  isPendingFirstAgentMessageRename: () => true,
  getFolderWorkspacePath: () => '\\\\wsl.localhost\\Ubuntu\\home\\user\\notes',
  getWorkspaceCreatedAt: () => 0,
  getBaseRef: () => undefined,
  nativeReads: () => ({
    listSessions: async () => ({ sessionIds: ['session-1'], hasUnreadable: false }),
    readFirst: async () => ({
      kind: 'found',
      prompt: 'fix the login bug',
      submittedAt: 1,
      sequence: 1
    })
  })
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  resetFirstWorkBranchRenameState()
  h.userActAtPreparation.length = 0
  h.debianAct.length = 0
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

describe('manual Try again on a WSL workspace', () => {
  it('runs as a user act on its distro, so the stopped-distro gate lets it start the distro', async () => {
    await retryFirstWorkRename(ID, deps)

    expect(h.userActAtPreparation).toEqual([true])
  })

  it("covers both the project runtime's distro and the folder's WSL-share distro", async () => {
    await retryFirstWorkRename(ID, {
      ...deps,
      getGenerationRuntime: () => ({ kind: 'wsl', distro: 'Debian' })
    })

    expect(h.debianAct).toEqual([true])
    expect(h.userActAtPreparation).toEqual([true])
  })

  it('covers a WSL-share folder whose project uses the Windows runtime', async () => {
    await retryFirstWorkRename(ID, { ...deps, getGenerationRuntime: () => ({ kind: 'host' }) })

    expect(h.userActAtPreparation).toEqual([true])
    expect(h.debianAct).toEqual([false])
  })
})
