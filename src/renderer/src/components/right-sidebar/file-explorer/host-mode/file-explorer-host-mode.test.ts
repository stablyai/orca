import { expect, it, vi } from 'vitest'
import { hostFileToOpen, resolveHostEntry } from './file-explorer-host-mode'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

const workspace = { worktreeId: 'wt-1', worktreePath: '/home/allen/codes' }

it("opens an outside file read-only, by the host's single-file grant and canonical path", async () => {
  const runtime = { kind: 'runtime', environmentId: 'env-1' } as const
  const clicked = '/home/allen/codes/notes.txt'
  callRuntimeRpc.mockResolvedValue({
    worktree: 'wt-1',
    relativePath: null,
    absolutePath: '/srv/real/notes.txt',
    exists: true,
    isDirectory: false,
    openTarget: {
      kind: 'absolute-file',
      provider: 'local',
      absolutePath: '/srv/real/notes.txt',
      grantId: 'grant-1'
    }
  })

  const resolution = await resolveHostEntry(
    runtime,
    clicked,
    { name: 'notes.txt', isDirectory: false, isSymlink: true },
    workspace
  )

  expect(hostFileToOpen(runtime, workspace, clicked, resolution)).toMatchObject({
    filePath: '/srv/real/notes.txt',
    relativePath: '/srv/real/notes.txt',
    runtimeEnvironmentId: 'env-1',
    terminalArtifactGrantId: 'grant-1',
    readOnly: true,
    hostBrowse: true
  })
})

it('keeps a backslash in a POSIX workspace file name', () => {
  expect(
    hostFileToOpen({ kind: 'local' }, workspace, '/home/allen/codes/a\\b.txt', {
      kind: 'file',
      realPath: '/home/allen/codes/a\\b.txt',
      workspaceRelativePath: 'a\\b.txt'
    }).relativePath
  ).toBe('a\\b.txt')
})
