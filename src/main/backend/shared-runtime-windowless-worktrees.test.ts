import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { partialRuntimeStore } from '../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { AgentStatusObservedPaneIdentities } from '../runtime/terminal/identity/agent-status-observed-pane-identity'
import { bindSharedRuntimeAgentHooks } from './shared-runtime-construction'

let cleanup: (() => void)[] = []

afterEach(() => {
  for (const clean of cleanup.toReversed()) {
    clean()
  }
  cleanup = []
})

it('lists a worktree an agent step made, without a window and before the scan cache ends', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-windowless-worktrees-')))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const repoPath = join(root, 'repo')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  git('init', '-q', repoPath)
  git(
    '-C',
    repoPath,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'a'
  )
  const repo: Repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'repo',
    badgeColor: '',
    addedAt: 0
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getAllWorktreeMeta: () => ({})
    })
  )
  const hooks = new AgentHookServer()
  cleanup.push(bindSharedRuntimeAgentHooks(runtime, hooks, new AgentStatusObservedPaneIdentities()))
  const announced: string[] = []
  cleanup.push(
    runtime.onClientEvent(
      (event) => {
        if (event.type === 'worktreesChanged') {
          announced.push(event.repoId)
        }
      },
      { clientStream: true }
    )
  )
  const listed = async () => (await runtime.repoScans.list(repo)).worktrees.map((row) => row.path)
  expect(await listed()).toEqual([repoPath])

  git('-C', repoPath, 'worktree', 'add', '-q', '-b', 'feature', join(root, 'feature'))
  hooks.ingestTerminalStatus({
    paneKey: 'tab-1:10000000-0000-4000-8000-000000000001',
    worktreeId: `repo-1::${repoPath}`,
    payload: { state: 'working', prompt: '', agentType: 'claude' }
  })

  await vi.waitFor(() => expect(announced).toEqual(['repo-1']), { timeout: 5_000 })
  expect(await listed()).toEqual([repoPath, join(root, 'feature')])
})
