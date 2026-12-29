import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  buildPosixRunnerScript,
  buildWindowsRunnerScript
} from '../../../workspace-hooks/setup-runner-script-text'
import { getSetupEnvVars } from '../../../workspace-hooks/setup-hook-env-vars'
import {
  getHookRuntimeTarget,
  getHookWslContext
} from '../../../workspace-hooks/hook-runtime-target'
import { resolveLocalProjectRuntimeForWorktreeId } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { resolveGitBashPathAsync } from '../../../pty/shell-startup/git-bash'
import { scriptDeclaresPosixShell } from '#shared/workspace-setup/setup-script-shebang'
import { buildWslExecArgs } from '#shared/shell/wsl/wsl-login-shell-command'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { mergePersistedWindowsPathAsync } from '../../../pty/environment/windows-environment-path'
import { createWindowsAppPathSnapshot } from '../../../pty/environment/windows-app-path'
import { getWslGuestEnvironment } from '../../../wsl/execution/wsl-guest-environment'
import { resolveWslExecutablePathAsync } from '../../../wsl/execution/wsl-executable-path'
import { resolveWslInteropSpawnCwdAsync } from '../../../wsl/execution/wsl-interop-spawn-directory'
import { createWslProcessGroupTermination } from '../../../git/command-runner/process-capture/wsl-process-group-termination'
import type { PipelineDefinition } from '#shared/pipelines/pipeline-schema'

/** The app's environment; on Windows with the persisted PATH, as a new terminal would see it. */
async function commandBaseEnv(): Promise<NodeJS.ProcessEnv> {
  if (process.platform !== 'win32') {
    return process.env
  }
  const env = createWindowsAppPathSnapshot(process.env)
  await mergePersistedWindowsPathAsync(env)
  return env
}

export async function runPipelineCommand(
  runtime: OrcaRuntimeService,
  worktreeId: string,
  stage: Extract<PipelineDefinition['stages'][number], { type: 'command' }>,
  signal: AbortSignal,
  /** Normal exit or a proven process-tree kill; never called when a cancelled tree may live on. */
  onTerminated?: () => void
) {
  const workspace = await runtime.parts.catalog.showManagedTerminalWorkspace(`id:${worktreeId}`)
  const root = await realpath(windowsFsPath(workspace.path))
  const cwd = await realpath(join(root, stage.cwd ?? '.'))
  const delta = relative(root, cwd)
  if (
    isAbsolute(delta) ||
    delta === '..' ||
    delta.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
  ) {
    throw new Error('Command cwd escapes its worktree')
  }
  const resolution = resolveLocalProjectRuntimeForWorktreeId(
    runtime.parts.host.requireStore(),
    worktreeId
  )
  if (resolution?.status === 'repair-required') {
    throw new Error('The workspace execution runtime needs repair')
  }
  const wsl = await getHookWslContext(workspace.path, getHookRuntimeTarget(resolution), [
    cwd,
    tmpdir()
  ])
  const directory = await mkdtemp(join(tmpdir(), 'orca-pipeline-'))
  try {
    const bash =
      process.platform !== 'win32' || wsl
        ? 'bash'
        : scriptDeclaresPosixShell(stage.run)
          ? await resolveGitBashPathAsync()
          : null
    const path = join(directory, bash ? 'command.sh' : 'command.cmd')
    await writeFile(
      path,
      bash ? buildPosixRunnerScript(stage.run) : buildWindowsRunnerScript(stage.run),
      { encoding: 'utf8', mode: 0o600 }
    )
    const repo = await runtime.showRepo(`id:${workspace.repoId}`)
    const setupEnv = getSetupEnvVars(repo, workspace.path)
    const env = {
      ...(await commandBaseEnv()),
      ...setupEnv,
      ORCA_BACKGROUND_LAUNCH: '1'
    }
    const host = wsl
      ? {
          program: await resolveWslExecutablePathAsync(),
          cwd: await resolveWslInteropSpawnCwdAsync()
        }
      : null
    const guest = wsl && host ? await getWslGuestEnvironment(wsl.distro, 4_000, host) : null
    if (wsl && !guest) {
      throw new Error('Cannot resolve the named WSL execution environment')
    }
    const termination = wsl ? createWslProcessGroupTermination(wsl.distro) : undefined
    const guestArgs =
      guest && wsl
        ? [
            guest.envBinary,
            `PATH=${guest.path}`,
            ...Object.entries(setupEnv).map(([key, value]) => `${key}=${wsl.toShellPath(value)}`),
            'ORCA_BACKGROUND_LAUNCH=1',
            'bash',
            '-c',
            'cd -- "$1" && exec bash "$2"',
            'orca-pipeline',
            wsl.toShellPath(cwd),
            wsl.toShellPath(path)
          ]
        : []
    const result = await runProcess(
      {
        program: host ? host.program : (bash ?? path),
        args: wsl
          ? buildWslExecArgs(wsl.distro, termination!.wrapGuestArgs(guestArgs))
          : bash
            ? [path]
            : [],
        cwd: host ? host.cwd : cwd,
        env: wsl ? { ...env, WSL_UTF8: '1' } : env,
        timeoutMs: Math.min(stage.timeoutMin * 60_000, 2_147_483_647),
        signal,
        maxOutputBytes: 64 * 1024,
        terminationBarrier: termination ?? 'wait-for-posix-group',
        ...(onTerminated ? { onChildTerminated: onTerminated } : {})
      },
      'tail'
    )
    return termination
      ? { ...result, stderr: termination.stripControlOutput(result.stderr) }
      : result
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
