import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../../../persistence/loading-store/store'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent-orca-user-data' } }))
vi.mock('../../../workspaces/catalog/repo-worktrees', () => ({
  listRepoWorktreeGraph: vi.fn(async () => [])
}))
import { resolveLocalFileRequestPath } from './local-file-access-resolution'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorization reads only these Store members.
const store = {
  getRepos: () => [],
  getProjects: () => [],
  getProjectGroups: () => [],
  getFolderWorkspaces: () => [],
  getSettings: () => ({ nestWorkspaces: false, workspaceDir: '' })
} as unknown as Store

const CHAT_MEDIA = { kind: 'chat-media' } as const

describe('chat media outside every workspace', () => {
  let root: string
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-chat-media-')))
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  it('reads audio and video files', async () => {
    const clip = join(root, 'demo.mp4')
    await writeFile(clip, 'x')
    await expect(resolveLocalFileRequestPath(clip, CHAT_MEDIA, store)).resolves.toBe(clip)
  })

  it('refuses other files, also behind a media name', async () => {
    const secret = join(root, 'id_rsa')
    const disguised = join(root, 'demo.mp4')
    await writeFile(secret, 'key')
    // A junction needs no privilege on Windows, where file symlinks do.
    if (process.platform === 'win32') {
      await mkdir(join(root, 'secrets'))
      await symlink(join(root, 'secrets'), disguised, 'junction')
    } else {
      await symlink(secret, disguised)
    }
    for (const path of [secret, disguised]) {
      await expect(resolveLocalFileRequestPath(path, CHAT_MEDIA, store)).rejects.toThrow(
        'Access denied'
      )
    }
  })
})
