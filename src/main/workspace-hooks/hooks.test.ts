import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { buildSetupRunnerCommand } from '#shared/agent-launch/startup/setup-runner-command'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import * as cli from '../cli/wsl/wsl-managed-cli'
import * as git from '../git/command-runner/git-exec-file'
import * as wsl from '../wsl/execution/wsl-runner'
import * as host from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { runHook } from './hooks'
import { createSetupRunnerScript } from './worktree-runner-script'

const repo = { id: 'repo', displayName: 'repo', path: 'C:\\src\\repo' }
const runtime = { wslDistro: 'Ubuntu' }
const identity = { worktreeId: 'feature', workspacePath: 'C:\\trees\\feature' }
const success = { code: 0, stderr: '', timedOut: false, environmentResolved: true }

afterEach(() => {
  vi.restoreAllMocks()
})

it('uses the distro mount for the hook cwd, workspace and managed CLI together', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.spyOn(getAppEnvironment(), 'getPath').mockReturnValue('C:\\Orca Data')
  vi.spyOn(cli, 'getManagedWslCliDir').mockReturnValue('C:\\Orca Data\\bin')
  vi.spyOn(wsl, 'runWslProcess').mockImplementation(async ({ cwd, env }) => ({
    ...success,
    stdout: env
      ? [
          cwd,
          env.ORCA_ROOT_PATH,
          env.ORCA_WORKTREE_PATH,
          env.ORCA_WSL_CLI_DIR,
          env.ORCA_USER_DATA_PATH
        ].join('\n')
      : '/drives/c\n'
  }))

  const result = await runHook('archive', 'C:\\trees', repo, undefined, runtime, {
    identity,
    hooks: { scripts: { archive: 'pwd' } }
  })
  expect(result).toEqual({
    success: true,
    output:
      '/drives/c/trees\n/drives/c/src/repo\n/drives/c/trees/feature\n/drives/c/Orca Data/bin\n/drives/c/Orca Data'
  })
})

it('reports a failed hook when WSL returns no usable drive mount', async () => {
  vi.spyOn(cli, 'getManagedWslCliDir').mockReturnValue(null)
  vi.spyOn(wsl, 'runWslProcess').mockResolvedValue({ ...success, stdout: '' })

  const result = await runHook('setup', 'C:\\trees', repo, undefined, runtime, {
    hooks: { scripts: { setup: 'pwd' } }
  })
  expect(result).toEqual({
    success: false,
    output: 'Orca could not find the Windows drive mount in WSL distro Ubuntu.'
  })
})

it('writes the setup runner on the host and launches it under the distro mount', async () => {
  const file = join(getAppEnvironment().getPath('userData'), 'setup-runner.sh')
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.spyOn(git, 'gitExecFileAsync').mockResolvedValue({
    stdout: 'D:\\git dir\\orca\\setup-runner.sh\n',
    stderr: ''
  })
  vi.spyOn(host, 'windowsFsPath').mockImplementation((path) => {
    if (path !== 'D:\\git dir\\orca\\setup-runner.sh') {
      throw new Error('Expected a host path for the runner write')
    }
    return file
  })
  vi.spyOn(wsl, 'runWslProcess').mockResolvedValue({ ...success, stdout: '/drives/d\n/drives/c\n' })

  const setup = await createSetupRunnerScript(
    repo,
    'C:\\trees',
    'pwd',
    runtime,
    undefined,
    undefined,
    identity
  )
  expect(await readFile(file, 'utf8')).toContain('pwd')
  expect(buildSetupRunnerCommand(setup.runnerScriptPath, 'windows', setup.shell)).toBe(
    "bash '/drives/d/git dir/orca/setup-runner.sh'"
  )
  expect(setup.envVars).toMatchObject({
    ORCA_ROOT_PATH: '/drives/c/src/repo',
    ORCA_WORKTREE_PATH: '/drives/c/trees/feature',
    CONDUCTOR_WORKSPACE_PATH: '/drives/c/trees/feature',
    SUPERSET_ROOT_PATH: '/drives/c/src/repo'
  })
})
