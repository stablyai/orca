import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { WorktreeCreate } from '#shared/rpc-contract/workspaces/worktree-create-params'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { buildManagedWorktreeCreateArgs } from '../../rpc/methods/workspaces/worktree-create-args'
import { prepareRuntimeLocalWorktreeSetup } from './runtime-local-worktree-setup'

it("starts the agent before or after setup as the create request says, whatever the project's saved choice", async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-startup-policy-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'repo')
  const worktreePath = join(root, 'worktree')
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid']
  await gitExecFileAsync(['init', '-q', path], { cwd: root })
  await gitExecFileAsync([...identity, 'commit', '-q', '--allow-empty', '-m', 'init'], {
    cwd: path
  })
  await gitExecFileAsync(['worktree', 'add', '-q', '-b', 'new', worktreePath], { cwd: path })

  const waits = async (saved: SetupAgentStartupPolicy, requested?: SetupAgentStartupPolicy) => {
    const repo: Repo = {
      id: 'r',
      path,
      displayName: 'r',
      badgeColor: '#666',
      addedAt: 1,
      hookSettings: {
        mode: 'auto',
        setupAgentStartupPolicy: saved,
        scripts: { setup: 'echo setup', archive: '' }
      }
    }
    const params = WorktreeCreate.parse({ repo: 'id:r', setupAgentStartupPolicy: requested })
    const { setup } = await prepareRuntimeLocalWorktreeSetup({
      request: buildManagedWorktreeCreateArgs(params, {}),
      repo,
      worktreePath,
      settings: getDefaultSettings(root),
      runtimeTarget: undefined,
      shouldUseSetupRunner: true
    })
    expect(setup).toBeDefined()
    return setup?.waitForAgentStartup === true
  }

  expect(await waits('start-immediately', 'wait-for-setup')).toBe(true)
  expect(await waits('wait-for-setup', 'start-immediately')).toBe(false)
  expect(await waits('wait-for-setup')).toBe(true)
  expect(await waits('start-immediately')).toBe(false)
})
