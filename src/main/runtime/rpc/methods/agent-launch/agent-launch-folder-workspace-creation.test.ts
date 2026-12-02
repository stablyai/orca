import { describe, expect, it, vi } from 'vitest'
import {
  createWarningFields,
  createWarningNote
} from '../../../../../shared/worktree/creation/create-warning-details'
import { readCreateWarningItems } from '../../../../../shared/worktree/creation/create-warning-details-schema'
import type { RpcContext } from '../../core'
import { agentLaunchFolderWorkspaceCreator } from './agent-launch-folder-workspace-creation'

function creator(startupTerminal: { spawned: boolean; handle?: string } | undefined) {
  const warning = createWarningFields(createWarningNote('Setup did not run.'))
  const runtime = {
    createFolderWorkspace: vi.fn(async () => ({
      folderWorkspace: { id: 'fw1' },
      ...(startupTerminal ? { startupTerminal } : {}),
      ...warning
    })),
    showTerminalWorkspaceLaunchScope: vi.fn(async () => ({
      id: 'scope1',
      path: '/work/folder',
      connectionId: null
    }))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the creator reads only these runtime members.
  const context = { runtime } as unknown as RpcContext
  const create = agentLaunchFolderWorkspaceCreator(context, 'claude')
  if (!create) {
    throw new Error('expected a folder workspace creator')
  }
  const args = { create: { projectGroupId: 'g1' }, startupAgent: 'claude' as const }
  return { launch: () => create(args), runtime }
}

describe('agentLaunchFolderWorkspaceCreator', () => {
  it('fails a launch whose promised agent terminal never started, after the workspace exists', async () => {
    const { launch, runtime } = creator(undefined)
    await expect(launch()).rejects.toThrow(
      'Could not start claude. Setup or agent startup did not complete.'
    )
    expect(runtime.createFolderWorkspace).toHaveBeenCalledTimes(1)
    expect(runtime.showTerminalWorkspaceLaunchScope).not.toHaveBeenCalled()
  })

  it('reports a started agent with its bound create warning', async () => {
    const { launch } = creator({ spawned: true, handle: 'term_1' })
    const result = await launch()
    expect(result).toMatchObject({ worktreeId: 'scope1', startupTerminalHandle: 'term_1' })
    expect(readCreateWarningItems(result)).toEqual([{ kind: 'note', text: 'Setup did not run.' }])
  })
})
