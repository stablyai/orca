import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { SessionInfo } from '../daemon/protocol/daemon-session-info'
import {
  hydrateLocalPtyRegistryAtBoot,
  recoverIncompleteLocalPtyRegistry
} from './hydrate-local-pty-registry'
import { listRegisteredPtys, unregisterPty } from './pty-registry'

const adapter = vi.hoisted(() => ({ listSessions: vi.fn(), observeConnectedSessions: vi.fn() }))
vi.mock('../daemon/providers/lifecycle/daemon-provider-state', () => ({
  getDaemonProvider: () => adapter
}))
vi.mock('../daemon/providers/lifecycle/daemon-provider-routing', () => ({
  getAllDaemonAdapters: () => [adapter]
}))

it('retries an incomplete recovery when a folder becomes a Git repository during observation', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pty-folder-conversion-')))
  const workspace = `repo::${dir.replaceAll('\\', '/')}`
  const ptyId = `${workspace}@@pty`
  try {
    let repo: Repo = {
      id: 'repo',
      path: dir,
      displayName: 'Fixture',
      badgeColor: '',
      addedAt: 0,
      kind: 'folder'
    }
    const metadata: Record<string, WorktreeMeta> = {
      [workspace]: {
        hostId: 'local',
        displayName: '',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0
      }
    }
    const store = {
      getRepos: () => [{ ...repo }],
      getRepo: () => ({ ...repo }),
      getProjectGroups: () => [],
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => metadata,
      getAllWorktreeMetaForHost: () => metadata,
      getWorktreeMeta: () => undefined
    }
    const session: SessionInfo = {
      sessionId: ptyId,
      incarnationId: 'fixture-incarnation',
      state: 'running',
      shellState: 'ready',
      isAlive: true,
      cwd: dir,
      pid: null,
      rows: 24,
      cols: 80,
      createdAt: 0
    }
    const absent = { ...session, sessionId: 'unknown::/fixture@@absent' }
    let finish!: (rows: SessionInfo[]) => void
    const pending = new Promise<SessionInfo[]>((resolve) => {
      finish = resolve
    })
    const observation = (sessions: Promise<SessionInfo[]>) => ({
      sessions,
      isActive: () => true,
      isCurrent: () => true,
      dispose: () => {}
    })
    adapter.listSessions.mockRejectedValueOnce(new Error('boot unavailable'))
    const bindings = new Map<string, string>()
    await hydrateLocalPtyRegistryAtBoot(store, (id, worktree) => bindings.set(id, worktree))
    adapter.observeConnectedSessions
      .mockImplementationOnce(() => observation(pending))
      .mockImplementation(() => observation(Promise.resolve([session, absent])))
    expect(recoverIncompleteLocalPtyRegistry()).toBe(true)

    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgSign=false',
        'commit',
        '--allow-empty',
        '-m',
        'fixture'
      ],
      { cwd: dir, stdio: 'ignore' }
    )
    repo = { ...repo, kind: 'git' }
    finish([session, absent])
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(bindings.size).toBe(0)
    expect(listRegisteredPtys().map(({ ptyId: id }) => id)).not.toContain(ptyId)
    expect(recoverIncompleteLocalPtyRegistry()).toBe(true)

    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 30_001)
    expect(recoverIncompleteLocalPtyRegistry()).toBe(true)
    await vi.waitFor(() => expect(bindings.get(ptyId)).toBe(workspace))
    expect(listRegisteredPtys().map(({ ptyId: id }) => id)).toEqual([ptyId])
    await vi.waitFor(() => expect(recoverIncompleteLocalPtyRegistry()).toBe(false))
  } finally {
    vi.restoreAllMocks()
    unregisterPty(ptyId)
    rmSync(dir, { recursive: true, force: true })
  }
})
