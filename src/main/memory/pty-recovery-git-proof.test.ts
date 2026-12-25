import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import type { SessionInfo } from '../daemon/protocol/daemon-session-info'
import {
  hydrateLocalPtyRegistryAtBoot,
  recoverIncompleteLocalPtyRegistry
} from './hydrate-local-pty-registry'
import { unregisterPty } from './pty-registry'

const adapter = vi.hoisted(() => ({ listSessions: vi.fn(), observeConnectedSessions: vi.fn() }))
vi.mock('../daemon/providers/lifecycle/daemon-provider-state', () => ({
  getDaemonProvider: () => adapter
}))
vi.mock('../daemon/providers/lifecycle/daemon-provider-routing', () => ({
  getAllDaemonAdapters: () => [adapter]
}))

function git(cwd: string, ...command: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgSign=false',
      ...command
    ],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  )
}

it('publishes PTYs with current Git proof and retries late inventory without reusing that proof', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pty-live-graph-')))
  const repoPath = join(dir, 'repo')
  const checkout = join(dir, 'checkout').replaceAll('\\', '/')
  const id = `repo::${checkout}@@pty`
  const lateId = `repo::${repoPath.replaceAll('\\', '/')}@@late`
  try {
    git(dir, 'init', repoPath)
    git(repoPath, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    git(repoPath, 'commit', '--allow-empty', '-m', 'fixture')
    git(repoPath, 'worktree', 'add', '-b', 'fixture', checkout)
    const repo: Repo = {
      id: 'repo',
      path: repoPath,
      displayName: 'Fixture',
      badgeColor: '',
      addedAt: 0,
      kind: 'git'
    }
    const store = {
      getRepos: () => [repo],
      getRepo: () => repo,
      getProjectGroups: () => [],
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeMetaForHost: () => ({}),
      getWorktreeMeta: () => undefined
    }
    const session: SessionInfo = {
      sessionId: id,
      state: 'running',
      shellState: 'ready',
      isAlive: true,
      cwd: checkout,
      pid: null,
      rows: 24,
      cols: 80,
      createdAt: 0
    }
    const late = { ...session, sessionId: lateId, cwd: repoPath }
    const active = (sessions = [session]) => ({
      sessions: Promise.resolve(sessions),
      isActive: () => true,
      isCurrent: () => true,
      dispose: () => {}
    })
    adapter.listSessions.mockRejectedValueOnce(new Error('boot unavailable'))
    const membership = new Map<string, boolean>()
    await hydrateLocalPtyRegistryAtBoot(store, (pty, worktree) => {
      membership.set(
        pty,
        git(repoPath, 'worktree', 'list', '--porcelain')
          .split('\n')
          .includes(`worktree ${worktree.slice('repo::'.length)}`)
      )
    })
    adapter.observeConnectedSessions
      .mockImplementationOnce(() => active())
      .mockImplementationOnce(() => {
        expect(membership.get(id)).toBe(true)
        git(repoPath, 'worktree', 'remove', checkout)
        return active([session, late])
      })
      .mockImplementation(() => active([session, late]))
    expect(recoverIncompleteLocalPtyRegistry()).toBe(true)
    await vi.waitFor(() => expect(membership.get(id)).toBe(true))
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(recoverIncompleteLocalPtyRegistry()).toBe(true)
    expect(membership.has(lateId)).toBe(false)

    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 30_001)
    expect(recoverIncompleteLocalPtyRegistry()).toBe(true)
    await vi.waitFor(() => expect(membership.get(lateId)).toBe(true))
    await vi.waitFor(() => expect(recoverIncompleteLocalPtyRegistry()).toBe(false))
  } finally {
    vi.restoreAllMocks()
    unregisterPty(id)
    unregisterPty(lateId)
    rmSync(dir, { recursive: true, force: true })
  }
})
