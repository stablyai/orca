import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  resolveSkillInstallDestination,
  type SkillInstallDestinationAuthority
} from './skill-install-destinations'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-skill-destination-'))
  roots.push(root)
  return root
}

function authority(
  homeDirectory: string,
  workspacePath?: string
): SkillInstallDestinationAuthority {
  return {
    environmentId: 'local',
    homeDirectory,
    resolveWorktree: async (id) => (workspacePath ? { id, path: workspacePath } : null),
    resolveFolderWorkspace: async () => null
  }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('resolveSkillInstallDestination home directory', () => {
  it('keeps the literal path of a linked home', async () => {
    const root = await tempRoot()
    const realHome = join(root, 'D-drive-users', 'me')
    const linkedHome = join(root, 'C-drive-users-me')
    await mkdir(realHome, { recursive: true })
    await symlink(realHome, linkedHome, 'junction')

    const destination = await resolveSkillInstallDestination(
      { scope: 'global' },
      authority(linkedHome)
    )

    expect(destination.homeDirectory).toBe(linkedHome)
  })

  it('keeps the real path of a home that is not itself a link', async () => {
    const root = await tempRoot()
    const realParent = join(root, 'real-users')
    const linkedParent = join(root, 'linked-users')
    await mkdir(join(realParent, 'me'), { recursive: true })
    await symlink(realParent, linkedParent, 'junction')

    const destination = await resolveSkillInstallDestination(
      { scope: 'global' },
      authority(join(linkedParent, 'me'))
    )

    expect(destination.homeDirectory).toBe(await realpath(join(realParent, 'me')))
  })

  it('still rejects a home that is missing, a file, or a dangling link', async () => {
    const root = await tempRoot()
    const file = join(root, 'home-file')
    const dangling = join(root, 'dangling-home')
    await writeFile(file, '')
    await symlink(join(root, 'missing'), dangling, 'junction')

    for (const home of [join(root, 'missing'), file, dangling]) {
      await expect(
        resolveSkillInstallDestination({ scope: 'global' }, authority(home))
      ).rejects.toThrow('skill-install-home-unavailable')
    }
  })

  it('keeps refusing a workspace path that is a link', async () => {
    const root = await tempRoot()
    const home = join(root, 'home')
    const realWorkspace = join(root, 'real-workspace')
    const linkedWorkspace = join(root, 'linked-workspace')
    await mkdir(home)
    await mkdir(realWorkspace)
    await symlink(realWorkspace, linkedWorkspace, 'junction')

    await expect(
      resolveSkillInstallDestination(
        { scope: 'workspace', worktreeId: 'wt-1' },
        authority(home, linkedWorkspace)
      )
    ).rejects.toThrow('skill-install-workspace-unavailable')
  })
})
