import { describe, expect, it } from 'vitest'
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
