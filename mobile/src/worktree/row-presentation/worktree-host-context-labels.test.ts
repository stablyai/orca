import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import {
  buildWorktreeHostContextOf,
  getTranslatedHostContextLabel
} from './worktree-host-context-labels'
import type { Worktree } from '../workspace-list/workspace-list-types'

const t = (key: string) => `<${key}>`

describe('getTranslatedHostContextLabel', () => {
  it("translates only this computer's built-in name", () => {
    const local = LOCAL_EXECUTION_HOST_ID
    const ssh = toSshExecutionHostId('Local Mac')
    expect(getTranslatedHostContextLabel(local, { hostPlatform: 'darwin' }, t)).toBe(
      '<hostScreen.workspaceOptionsSheet.localMac>'
    )
    expect(getTranslatedHostContextLabel(local, { hostPlatform: 'win32' }, t)).toBe(
      '<hostScreen.workspaceOptionsSheet.localWindows>'
    )
    expect(getTranslatedHostContextLabel(local, { hostPlatform: 'linux' }, t)).toBe(
      '<hostScreen.workspaceOptionsSheet.localLinux>'
    )
    expect(getTranslatedHostContextLabel(local, { hostPlatform: null }, t)).toBe(
      '<hostScreen.workspaceOptionsSheet.thisComputer>'
    )
    const hostLabelById = new Map([[local, 'Local Mac']])
    expect(getTranslatedHostContextLabel(local, { hostLabelById, hostPlatform: 'darwin' }, t)).toBe(
      'Local Mac'
    )
    expect(getTranslatedHostContextLabel(ssh, { hostPlatform: 'darwin' }, t)).toBe('Local Mac')
  })
})

describe('buildWorktreeHostContextOf', () => {
  it('names the host of a worker workspace even when every row shares it', () => {
    const row = (worktreeId: string, taskTitle: string | null): Worktree => ({
      worktreeId,
      repoId: 'repo',
      repo: 'repo',
      branch: 'main',
      displayName: worktreeId,
      path: `/work/${worktreeId}`,
      liveTerminalCount: 0,
      hasAttachedPty: false,
      unread: false,
      isPinned: false,
      linkedPR: null,
      hostId: LOCAL_EXECUTION_HOST_ID,
      agents: [
        {
          paneKey: `${worktreeId}:1`,
          parentPaneKey: null,
          state: 'working',
          agentType: 'claude',
          prompt: '',
          taskTitle,
          displayName: null,
          lastAssistantMessage: null,
          toolName: null,
          toolInput: null,
          interrupted: false,
          stateStartedAt: 1,
          updatedAt: 1
        }
      ]
    })
    const worker = row('wt-worker', 'Fix the parser')
    const plain = row('wt-plain', null)
    const contextOf = buildWorktreeHostContextOf([worker, plain], {
      repoHostIdByRepoId: new Map(),
      hostLabelById: new Map(),
      hostPlatform: 'linux',
      hostHealthById: new Map()
    })
    expect(contextOf(worker)?.hostContextLabel).toBe('Local Linux')
    expect(contextOf(plain)).toBeUndefined()
  })
})
