import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { dirname, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { shouldWaitForSetupBeforeAgentStartup } from '#shared/workspace-setup/setup-agent-startup-policy'
import {
  nativeWindowsPathToPosixShellPath,
  type SetupRunnerShell
} from '#shared/agent-launch/startup/setup-runner-command'
import { scriptDeclaresPosixShell } from '#shared/workspace-setup/setup-script-shebang'
import { resolveWindowsShellStartupFamily } from '#shared/shell/launch/windows-terminal-shell'
import {
  resolveWindowsGitBashShellPathAsync,
  type SetupGitBashProbe
} from '../pty/shell-startup/git-bash'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { withRepositoryGitCause } from '../git/repository-git-cause'
import { isLocalGitRuntimeRouterInstalled } from '../git/command-runner/host-routing/local-git-runtime-route'
import { readWorktreeGitPath } from '../git/worktrees/catalog/worktree-git-path'
import { resolveWslWorktreeGitPath } from '../git/worktrees/catalog/wsl-worktree-git-path'
import { knownWslAutomountRoots } from '../wsl/filesystem/wsl-automount-root'
import { isWslPath } from '../wsl/filesystem/unc-path-access'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { toWindowsWslPath, toLinuxPath } from '#shared/file-access/wsl-paths'
import {
  getHookRuntimeTarget,
  getHookWslContext,
  resolveWslHookPaths,
  type HookRuntimeTarget
} from './hook-runtime-target'
import { getSetupRunnerEnvVars, type HookWorkspaceIdentity } from './setup-hook-env-vars'
import { ignoreFolderSetupRunners, newFolderSetupRunnerPath } from './folder-setup-runner-files'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { devcontainerSetup } from './devcontainer-setup'
import { buildPosixRunnerScript, buildWindowsRunnerScript } from './setup-runner-script-text'

import type { WorkspaceHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { WorktreeSetupLaunch } from '#shared/worktree/creation/launch-types'
import type { SetupAgentStartupPolicy } from '#shared/workspace-setup/orca-yaml-hook-types'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'

type SetupRunnerShellSettings = Record<string, unknown> | undefined

async function getGitPath(cwd: string, relativePath: string): Promise<string> {
  const { stdout } = await withRepositoryGitCause(
    cwd,
    {},
    { family: 'setup', reason: 'setup-runner', cache: 'uncached' },
    () =>
      gitExecFileAsync(['rev-parse', '--git-path', relativePath], {
        cwd,
        // Preserve the native fallback even for a Windows-drive WSL-runtime project.
        hostGit: true,
        timeout: 15_000
      })
  )
  return stdout.trim()
}

export type SetupScriptRunner = {
  family: SetupRunnerShell['family']
  /** Spells a host path the way the runner's shell reads it. */
  toShellPath: (hostPath: string) => string
}

/** The shell that runs a setup script starting with `script` in this worktree. */
export function resolveSetupScriptRunner(
  worktreePath: string,
  script: string,
  projectRuntime?: ProjectExecutionRuntimeResolution | HookRuntimeTarget,
  setupShell?: SetupRunnerShell
): SetupScriptRunner {
  if (isWslPath(worktreePath) || getHookRuntimeTarget(projectRuntime)?.wslDistro) {
    return { family: 'posix', toShellPath: toLinuxPath }
  }
  if (process.platform !== 'win32') {
    return { family: 'posix', toShellPath: (hostPath) => hostPath }
  }
  // Preserve existing Windows cmd script syntax; only a shebang opts into bash, regardless of terminal preference.
  return setupShell?.family === 'posix' && scriptDeclaresPosixShell(script)
    ? { family: 'posix', toShellPath: nativeWindowsPathToPosixShellPath }
    : { family: 'cmd', toShellPath: (hostPath) => hostPath }
}

export async function createSetupRunnerScript(
  repo: WorkspaceHookOwner,
  worktreePath: string,
  script: string,
  projectRuntime?: ProjectExecutionRuntimeResolution | HookRuntimeTarget,
  setupShell?: SetupRunnerShell,
  projectStartupPolicy?: SetupAgentStartupPolicy,
  identity?: HookWorkspaceIdentity
): Promise<WorktreeSetupLaunch> {
  return createWorktreeRunnerScript({
    identity,
    repo,
    worktreePath,
    script,
    runnerBaseName: 'setup-runner',
    runtimeTarget: getHookRuntimeTarget(projectRuntime),
    waitForAgentStartup: shouldWaitForSetupBeforeAgentStartup(
      repo.hookSettings?.setupAgentStartupPolicy,
      projectStartupPolicy
    ),
    setupShell
  })
}

async function createWorktreeRunnerScript(args: {
  repo: WorkspaceHookOwner
  worktreePath: string
  script: string
  runnerBaseName: 'setup-runner'
  runtimeTarget?: HookRuntimeTarget
  waitForAgentStartup?: boolean
  setupShell?: SetupRunnerShell
  identity?: HookWorkspaceIdentity
}): Promise<WorktreeSetupLaunch> {
  const {
    repo,
    worktreePath,
    script,
    runnerBaseName,
    runtimeTarget,
    waitForAgentStartup,
    setupShell,
    identity
  } = args
  const wslInfo = getHookWslContext(worktreePath, runtimeTarget)
  const nativeWindowsWorktree = process.platform === 'win32' && !wslInfo
  const runner = resolveSetupScriptRunner(worktreePath, script, runtimeTarget, setupShell)
  // Report the typing shell, not the runner format: cmd /c typed through Git Bash triggers MSYS path rewriting.
  const launchShell: SetupRunnerShell | undefined = nativeWindowsWorktree
    ? (setupShell ?? { family: 'cmd' })
    : process.platform === 'win32' && wslInfo
      ? { family: 'posix', executable: 'wsl.exe' }
      : undefined
  const runnerExtension = runner.family === 'cmd' ? 'cmd' : 'sh'
  const runnerScriptPath = isFolderRepo(repo)
    ? newFolderSetupRunnerPath(
        worktreePath,
        requireFolderIdentity(identity).worktreeId,
        runnerExtension
      )
    : await resolveGitRunnerScriptPath(
        worktreePath,
        runnerBaseName,
        runnerExtension,
        wslInfo?.distro
      )

  const envVars = getSetupRunnerEnvVars(
    repo,
    worktreePath,
    identity,
    wslInfo ? undefined : runner.toShellPath
  )
  const guest = wslInfo
    ? await resolveWslHookPaths(wslInfo.distro, runnerScriptPath, envVars)
    : undefined

  // WSL can refuse drive mounts over UNC. Only the launch uses the guest path.
  const runnerFsPath = windowsFsPath(runnerScriptPath)
  await mkdir(dirname(runnerFsPath), { recursive: true })
  if (isFolderRepo(repo)) {
    await ignoreFolderSetupRunners(dirname(dirname(runnerFsPath)))
  }

  const steps = devcontainerSetup(repo, script)
  if (runner.family === 'cmd') {
    await writeFile(runnerFsPath, buildWindowsRunnerScript(script, true, steps), 'utf-8')
  } else {
    await writeFile(runnerFsPath, buildPosixRunnerScript(script, steps), 'utf-8')
    if (!nativeWindowsWorktree) {
      await chmod(runnerFsPath, 0o755)
    }
  }

  return {
    runnerScriptPath: guest?.path ?? runnerScriptPath,
    envVars: guest?.env ?? envVars,
    ...(launchShell ? { shell: launchShell } : {}),
    ...(waitForAgentStartup === true ? { waitForAgentStartup: true } : {})
  }
}

function requireFolderIdentity(identity: HookWorkspaceIdentity | undefined): HookWorkspaceIdentity {
  if (!identity) {
    throw new Error('A folder workspace setup runner needs the workspace it runs for.')
  }
  return identity
}

async function resolveGitRunnerScriptPath(
  worktreePath: string,
  runnerBaseName: 'setup-runner',
  runnerExtension: 'sh' | 'cmd',
  wslDistro: string | undefined
): Promise<string> {
  // Linked worktrees have .git files; resolve the per-worktree gitdir through Git.
  const gitRelPath = `orca/${runnerBaseName}.${runnerExtension}`
  // Read the link with the project-runtime Git router (if WSL Git made the worktree, host Git can't). A worktree
  // inside a distro never runs synchronous Git: that would be a synchronous wsl.exe on the main thread.
  const fromLink = isWslPath(worktreePath)
    ? await resolveWslWorktreeGitPath(worktreePath, gitRelPath)
    : isLocalGitRuntimeRouterInstalled()
      ? await readWorktreeGitPath(worktreePath, gitRelPath, knownWslAutomountRoots())
      : null
  if (fromLink) {
    return fromLink
  }

  const gitPath = await getGitPath(worktreePath, gitRelPath)
  if (!wslDistro || isWindowsAbsolutePathLike(gitPath)) {
    return gitPath
  }
  // Git can report a path relative to the checkout when .git is a directory.
  return gitPath.startsWith('/')
    ? toWindowsWslPath(gitPath, wslDistro)
    : win32.join(worktreePath, gitPath)
}

export async function resolveSetupRunnerShellAsync(
  settings: SetupRunnerShellSettings,
  platform: NodeJS.Platform = process.platform,
  options: {
    gitBashProbe?: SetupGitBashProbe
    resolveGitBashShellPath?: (shell: string) => string | null | Promise<string | null>
  } = {}
): Promise<SetupRunnerShell | undefined> {
  if (platform !== 'win32') {
    return undefined
  }

  const terminalWindowsShell = settings?.terminalWindowsShell
  const configuredShell =
    typeof terminalWindowsShell === 'string' && terminalWindowsShell.trim()
      ? terminalWindowsShell.trim()
      : 'powershell.exe'
  const shellBasename = configuredShell.replaceAll('\\', '/').split('/').pop()?.toLowerCase()
  const family = resolveWindowsShellStartupFamily(configuredShell)
  if (family === 'posix' && shellBasename !== 'wsl.exe' && shellBasename !== 'wsl') {
    // Match PTY Git Bash resolution; other bash flavors do not use the runner's MSYS /c/... paths.
    const resolveGitBashShellPath =
      options.resolveGitBashShellPath ??
      ((shell: string) => resolveWindowsGitBashShellPathAsync(shell, { platform }))
    const probe = options.gitBashProbe
    // A miss still goes through the cache, so a create that outlives it searches again.
    if (
      (probe?.shell === configuredShell && probe.path) ||
      (await resolveGitBashShellPath(configuredShell))
    ) {
      // A POSIX terminal can launch bash; each script's shebang still decides its runner format.
      return { family: 'posix' }
    }
  }

  // PowerShell and WSL-as-terminal can invoke existing Windows cmd scripts without changing their syntax.
  return { family: 'cmd' }
}
