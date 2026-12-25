import { expect, it } from 'vitest'
import {
  MOVED_REPO,
  seedRecordedWslMove
} from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  rowlessWslMovedProjectForWorkspace,
  wslMovedChatCheckpointFolder,
  wslMovedChatSource
} from './wsl-moved-chat-record-lookup'

it('resolves a row-less moved worktree on a drive its move mapped to the distro', async () => {
  const seeded = await seedRecordedWslMove(MOVED_REPO, {
    mappedDrives: [{ letter: 'Z', share: '\\\\wsl.localhost\\Ubuntu' }]
  })
  try {
    const store = { getRepos: () => [] }
    expect(rowlessWslMovedProjectForWorkspace(store, 'repo-1::Z:\\home\\dev\\repo-1')).toEqual(
      MOVED_REPO
    )
    expect(rowlessWslMovedProjectForWorkspace(store, 'repo-1::Y:\\home\\dev\\repo-1')).toBeNull()
  } finally {
    seeded.cleanup()
  }
})

it('resolves a row-less moved worktree on a Windows drive, and no other folder there', async () => {
  const seeded = await seedRecordedWslMove(MOVED_REPO, {
    driveFolders: [
      { letter: 'C', share: '\\\\wsl.localhost\\Ubuntu\\mnt\\c', folder: 'C:\\trees\\wt' }
    ]
  })
  try {
    const store = { getRepos: () => [] }
    expect(rowlessWslMovedProjectForWorkspace(store, 'repo-1::C:\\trees\\wt')).toEqual(MOVED_REPO)
    expect(rowlessWslMovedProjectForWorkspace(store, 'repo-1::C:\\trees\\other')).toBeNull()
  } finally {
    seeded.cleanup()
  }
})

it("keeps a moved chat in its own folder on a Windows drive, not in the distro's view of it", async () => {
  const folder = 'C:\\trees\\wt'
  const seeded = await seedRecordedWslMove(MOVED_REPO, {
    driveFolders: [{ letter: 'C', share: '\\\\wsl.localhost\\Ubuntu\\mnt\\c', folder }]
  })
  try {
    const workspaceId = `repo-1::${folder}`
    expect(wslMovedChatSource(workspaceId)).toMatchObject({ path: folder, sharePath: folder })
    expect(wslMovedChatCheckpointFolder({ executionHostId: 'local', workspaceId }, folder)).toBe(
      folder
    )
  } finally {
    seeded.cleanup()
  }
})
