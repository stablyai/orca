import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { resolveProjectFolders } from './container-project-folders'
import { containerRunArgs, projectMounts } from './container-run-args'

const HOME = '/Users/me'

describe('container mounts', () => {
  it('mounts only the project folders, the sign-ins, the server and the volume', () => {
    const args = containerRunArgs({
      name: 'orca-abc',
      image: 'orca-sandbox:1',
      port: 5000,
      cpus: 4,
      memoryGb: 8,
      homeDir: HOME,
      projectFolders: [
        '/Users/me/code/app',
        '/Users/me/code/app/.worktrees/one',
        '/Users/me/code/app-two',
        '/Users/me/orca/workspaces/orca-abc'
      ],
      signInFolder: '/data/sign-ins',
      server: {
        serverDir: '/data/server',
        nodeDir: '/data/node',
        nodeName: 'node',
        nodeSha256: 'f'
      },
      gitConfig: []
    })
    expect(args.filter((_arg, index) => args[index - 1] === '--volume')).toEqual([
      'orca-abc-data:/root',
      '/data/sign-ins:/opt/orca-sign-ins',
      '/data/server:/opt/orca-source/orcad:ro',
      '/data/node:/opt/orca-source/runtimes/node-f/bin:ro',
      '/Users/me/code/app:/Users/me/code/app',
      '/Users/me/code/app-two:/Users/me/code/app-two',
      '/Users/me/orca/workspaces/orca-abc:/Users/me/orca/workspaces/orca-abc'
    ])
    expect(args).not.toContain('--mount')
    expect(args).not.toContain('--ssh')
    expect(args).not.toContain('--publish-socket')
  })

  it.each(['/', '/Users', '/Users/me', '/Users/me/', 'code/app', '/Users/me/a:/Users/me'])(
    'refuses %s',
    (folder) => {
      expect(() => projectMounts([folder], HOME)).toThrow('A container cannot use')
    }
  )
})

// An agent in a container can write to the project, so it can prepare these for the next container.
describe('project folders that lead out of the project', () => {
  let root: string
  let project: string
  let secret: string

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-container-folders-')))
    project = join(root, 'project')
    secret = join(root, 'secret')
    await mkdir(project)
    await mkdir(secret)
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  // Windows needs a special permission to create links.
  it.skipIf(process.platform === 'win32')(
    'refuses a member that is a link to a folder outside',
    async () => {
      const member = join(project, 'member')
      await symlink(secret, member)
      await expect(
        resolveProjectFolders([
          { path: project, kind: 'folder' },
          { path: member, kind: 'folder' }
        ])
      ).rejects.toThrow('is a link to a folder outside the project')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'refuses a link to a folder outside when the project itself is reached by a link',
    async () => {
      const alias = join(root, 'alias')
      await symlink(project, alias)
      await symlink(secret, join(project, 'link'))
      await mkdir(join(secret, 'inner'))
      for (const member of ['link', 'link/inner']) {
        await expect(
          resolveProjectFolders([
            { path: alias, kind: 'folder' },
            { path: join(project, member), kind: 'folder' }
          ])
        ).rejects.toThrow('is a link to a folder outside the project')
      }
    }
  )

  it('refuses a repo whose git folder is outside, and accepts a normal repo', async () => {
    await gitExecFileAsync(['init', '--quiet'], { cwd: secret })
    await writeFile(join(project, '.git'), `gitdir: ${join(secret, '.git')}\n`)
    await expect(resolveProjectFolders([{ path: project, kind: 'git' }])).rejects.toThrow(
      'is outside that folder'
    )
    expect(await resolveProjectFolders([{ path: secret, kind: 'git' }])).toEqual([secret])
  })
})
