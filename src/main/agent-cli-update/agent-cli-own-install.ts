// The user's own agent CLI on this host, as a new chat finds it; never Orca's copy.

import { access, readFile, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, delimiter, isAbsolute, join, relative, win32 } from 'node:path'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { hasExplicitTuiLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { packagedCommandFile } from '../../shared/shell/command-resolution/packaged-command-file'
import { isCodexAppFallback } from '../../shared/shell/command-resolution/codex-app-launcher'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { installedManagedAgentCommand } from '../managed-agent-cli/managed-agent-cli-registry'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../runtime/agent-session/launch/structured-agent-launch-support'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import { readWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import { agentCliPackageManager, type AgentCliPackageManager } from './agent-cli-package-manager'
import { systemPackageFor } from './agent-cli-system-package'
import { nixConfigurationPackage } from './agent-cli-nix-configuration'
import {
  isMiseBinary,
  isMiseShim,
  miseShimTarget,
  miseToolFor,
  type MiseTool
} from './agent-cli-mise-tool'
import { voltaShim } from './agent-cli-volta-package'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { quotePosixShellUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'
import { gajaeCodeDistTag } from '../gajae-code/gajae-code-configured-model'
import { latestAgentCliRelease } from './agent-cli-latest-release'

export type AgentCliUpdateSettings = LaunchEnvironmentSettings &
  Partial<
    Pick<
      GlobalSettings,
      'agentCmdOverrides' | 'disabledTuiAgents' | 'checkAgentCliUpdates' | 'agentCliUpdateMode'
    >
  >

/** What its package manager says of an install: its version, the one on offer, and the upgrade. */
export type ManagedPackage = Omit<MiseTool, 'installedVersion'> & {
  /** Absent when the manager names the command itself, so versions needn't match to prove it. */
  installedVersion?: string
  /** The manager's shim dispatches this command directly, so it always owns the plan and release check. */
  ownsCommand?: true
}

export type OwnAgentCli = {
  program: string
  /** The installed file behind any PATH link, which says how it was installed. */
  realPath: string
  /** The npm or bun that owns it, when its own link leads to it. */
  packageManager?: AgentCliPackageManager
  /** On Windows, the npm prefix that holds both its shim and its package; PATH's npm may use another. */
  windowsNpmPrefix?: string
  env: Record<string, string>
  /** The command name the user types. */
  command: string
  /** Read as a chat's version check reads it. */
  version: { prefixArgs: readonly string[]; env: Record<string, string> }
  /** The folder holding the installed file, when this account can't write to it. */
  unwritableDirectory?: string
  /** Set when mise, Volta, a Nix configuration or a Linux system package manager owns the installed file. */
  managedPackage?: ManagedPackage
}

// A WSL host can't run a Windows-drive copy, so it isn't the user's own install there.
const WINDOWS_DRIVE_MOUNT = /^\/mnt\/[a-z]\//i

function windowsNpmPrefixOf(shim: string | null, realPath: string): string | undefined {
  if (!shim || !/\.cmd$/i.test(shim)) {
    return undefined
  }
  const folder = win32.dirname(shim)
  return /^node_modules\\/i.test(win32.relative(folder, realPath)) ? folder : undefined
}

// npm writes this for a bin that names Bun, as GJC's does.
const BUN_CMD_SHIM_SCRIPT =
  /^\s*SET "_prog=bun"\r?$[\s\S]*& "%_prog%" +"%dp0%\\(node_modules\\[^"%\r\n]+)" +%\*\s*$/m
// pnpm's shim for the same bin, whose script is in its global store.
const PNPM_BUN_SHIM_SCRIPT = /^\s*bun +"%~dp0\\([^"%\r\n]*node_modules\\[^"%\r\n]+)" +%\*\s*$/m

/** The script a Windows npm or Bun shim runs GJC from; null for GJC's own standalone program. */
async function gajaeCodeShimScript(realPath: string): Promise<string | null> {
  if (/\.cmd$/i.test(realPath)) {
    const shim = await readFile(realPath, 'utf8').catch(() => '')
    const script = (BUN_CMD_SHIM_SCRIPT.exec(shim) ?? PNPM_BUN_SHIM_SCRIPT.exec(shim))?.[1]
    return script ? win32.resolve(win32.dirname(realPath), script) : null
  }
  if (!/\.exe$/i.test(realPath)) {
    return null
  }
  // Bun keeps the target beside its shim, in UTF-16 up to a quote, from the bin folder's parent.
  const target = await readFile(realPath.replace(/\.exe$/i, '.bunx'), 'utf16le').catch(() => '')
  const end = target.indexOf('"')
  return end > 0 ? win32.resolve(win32.dirname(realPath), '..', target.slice(0, end)) : null
}

async function installedFile(
  program: string,
  programRealPath: string | null,
  findMise: () => Promise<string>,
  env: Record<string, string>
): Promise<string | null> {
  if (programRealPath && isMiseShim(program, programRealPath, env)) {
    const target = await miseShimTarget(program, await findMise(), env)
    return target ? packagedCommandFile(target) : programRealPath
  }
  return packagedCommandFile(program, programRealPath)
}

/** Whose copy a running agent is: the user's own, Orca's, or not proven either way. */
export type AgentCliOwner = 'own' | 'orca' | 'unknown'

/** Orca's own copies live in its data folder and update without asking. */
async function isOrcaAgentCopy(realPath: string): Promise<boolean> {
  const root = join(getProfileUserDataPath(), 'agent-runtimes')
  const realRoot = await realpath(root).catch(() => root)
  return isPathInsideOrEqual(root, realPath) || isPathInsideOrEqual(realRoot, realPath)
}

/** Whose copy the program a chat just started is; call it only for a process this launch spawned. */
export async function launchedAgentCliOwner(launch: {
  command: string
  prefixArgs?: readonly string[]
  /** A Command setting may name a wrapper, which has no update of its own. */
  custom?: boolean
}): Promise<AgentCliOwner> {
  const { command } = launch
  if (launch.custom || launch.prefixArgs?.length || !isAbsolute(command)) {
    return 'unknown'
  }
  const file = await packagedCommandFile(command)
  if (!file) {
    return 'unknown'
  }
  if (await isOrcaAgentCopy(file)) {
    return 'orca'
  }
  // A version manager's shim can run another copy in this folder than the one Orca updates.
  return VERSION_MANAGER_BIN.test(command) || SHIM_LAUNCHER.test(file) ? 'unknown' : 'own'
}

async function gajaeCodeManagedPackage(
  programRealPath: string | null,
  realPath: string,
  env: Record<string, string>,
  packageManager: AgentCliPackageManager | null
): Promise<ManagedPackage | undefined> {
  let packagePath: string
  let installCommand: string
  // Windows npm puts its .cmd shim beside node_modules rather than linking from bin/.
  if (!packageManager) {
    if (!programRealPath || !/\.cmd$/i.test(programRealPath)) {
      return undefined
    }
    const prefix = win32.dirname(win32.normalize(programRealPath))
    packagePath = win32.relative(win32.join(prefix, 'node_modules'), realPath)
    const appData = readEnvironmentVariable(env, 'APPDATA', 'win32')
    if (
      (!appData || win32.join(appData, 'npm').toLowerCase() !== prefix.toLowerCase()) &&
      !(await access(join(dirname(programRealPath), 'npm.cmd')).then(
        () => true,
        () => false
      ))
    ) {
      return undefined
    }
    // NPM_CONFIG_PREFIX may name another prefix, so name this shim's. cmd and PowerShell expand
    // some characters even inside double quotes; such a prefix gets the manual guidance instead.
    if (/["%$`!]/.test(prefix)) {
      return undefined
    }
    installCommand = `npm install -g --prefix "${prefix}"`
  } else {
    packagePath = relative(packageManager.packageRoot, realPath)
    const bin = await realpath(dirname(packageManager.link)).catch(() => null)
    if (!bin) {
      return undefined
    }
    if (packageManager.kind === 'bun') {
      // Bind both directories; the shell running this command may have a different Bun config.
      const bun = packageManager.managerOnPath
        ? 'bun'
        : quotePosixShellUnlessPlain(join(bin, 'bun'))
      const globalDir = quotePosixShellUnlessPlain(join(bin, '..', 'install', 'global'))
      installCommand = `BUN_INSTALL_GLOBAL_DIR=${globalDir} BUN_INSTALL_BIN=${quotePosixShellUnlessPlain(bin)} ${bun} add -g`
    } else {
      // A custom prefix may have no npm, and PATH's npm can default to a different prefix.
      installCommand = `npm install -g --prefix ${quotePosixShellUnlessPlain(dirname(bin))}`
    }
  }
  // Only the package directly installed in the owning manager's prefix owns its shim.
  const pkg = /^(gajae-code|@gajae-code[/\\]coding-agent)(?:[/\\]|$)/
    .exec(packagePath)?.[1]
    .replaceAll('\\', '/')
  if (!pkg) {
    return undefined
  }
  const tag = await gajaeCodeDistTag(env)
  return {
    ownsCommand: true,
    candidateVersion: () => latestAgentCliRelease({ kind: 'npm', package: pkg, tag }),
    upgradeCommand: `${installCommand} ${pkg}@${tag}`
  }
}

export async function findOwnAgentCli(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings
): Promise<OwnAgentCli | null> {
  const spec = acpLaunchSpecFor(agent)
  // A Command setting may name a wrapper, which has no update of its own; chats that ignore it
  // still run the stock CLI.
  if (!spec?.ignoreAgentCommandSetting && hasExplicitTuiLaunchCommand(settings, agent)) {
    return null
  }
  const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
  const homePath = env.HOME ?? env.USERPROFILE
  // ACP chats also search their installers' folders after PATH.
  const command = spec?.command ?? agent
  const pathEnv = [
    readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path,
    ...(spec?.installDirectories({ env, homePath: homePath ?? homedir() }) ?? [])
  ]
    .filter(Boolean)
    .join(delimiter)
  const effectivePathEnv = pathEnv || null
  const program = await resolveCliCommandAsync(command, {
    pathEnv: effectivePathEnv,
    ...(homePath ? { homePath } : {})
  })
  if (
    !isAbsolute(program) ||
    WINDOWS_DRIVE_MOUNT.test(program) ||
    (agent === 'codex' &&
      isCodexAppFallback(program, effectivePathEnv) &&
      installedManagedAgentCommand('codex') !== null)
  ) {
    return null
  }
  const programRealPath = await realpath(program).catch(() => null)
  let misePath: Promise<string> | undefined
  const findMise = () =>
    (misePath ??=
      programRealPath && isMiseBinary(programRealPath)
        ? Promise.resolve(programRealPath)
        : resolveCliCommandAsync('mise', {
            pathEnv: effectivePathEnv,
            ...(homePath ? { homePath } : {})
          }))
  const volta = await voltaShim(agent, program, programRealPath ?? '', env)
  const realPath =
    (volta && (await packagedCommandFile(volta.target))) ??
    (agent === 'gajae-code' && programRealPath
      ? await gajaeCodeShimScript(programRealPath)
      : null) ??
    (await installedFile(program, programRealPath, findMise, env))
  if (!realPath || (await isOrcaAgentCopy(realPath))) {
    return null
  }
  const unwritableDirectory = await unwritableInstallDirectory(realPath)
  const packageManager = await agentCliPackageManager(program, realPath, env)
  const managedPackage =
    volta?.managedPackage ??
    (await miseToolFor(realPath, findMise, env)) ??
    (managedElsewhere(realPath)
      ? null
      : ((await nixConfigurationPackage(
          program,
          realPath,
          // The PATH the command was found on, as the lookup falls back to Orca's own.
          effectivePathEnv ??
            readWindowsDiscoveryPath(process.env) ??
            process.env.PATH ??
            process.env.Path ??
            ''
        )) ??
        (await systemPackageOf(realPath)) ??
        (agent === 'gajae-code'
          ? await gajaeCodeManagedPackage(programRealPath, realPath, env, packageManager)
          : undefined)))
  const windowsNpmPrefix = windowsNpmPrefixOf(programRealPath, realPath)
  return {
    program,
    realPath,
    ...(packageManager ? { packageManager } : {}),
    ...(windowsNpmPrefix ? { windowsNpmPrefix } : {}),
    env,
    command,
    version: { prefixArgs: spec?.versionArgs ?? [], env: { ...env, ...spec?.env } },
    ...(unwritableDirectory ? { unwritableDirectory } : {}),
    ...(managedPackage ? { managedPackage } : {})
  }
}

async function systemPackageOf(realPath: string): Promise<ManagedPackage | null> {
  const found = await systemPackageFor(realPath)
  return found && { ...found, candidateVersion: async () => found.candidateVersion }
}

// A shim its manager has no version for resolves to that manager's own binary.
const SHIM_LAUNCHER = /\/(?:mise|volta-shim)$/
const VERSION_MANAGER_BIN = /[\\/](?:shims|\.?volta[\\/]bin)[\\/]/i

const managedElsewhere = (realPath: string): boolean =>
  /\/(?:Cellar|Caskroom)\//.test(realPath) || SHIM_LAUNCHER.test(realPath)

// Native Claude Code on macOS may run from a signed App Management-protected .app;
// `claude update` adds a sibling bundle and repoints the version link.
const CLAUDE_MACOS_NATIVE_BUNDLE =
  /^(.*\/claude\/versions)\/bundles\/([^/]+)\/claude\.app\/Contents\/MacOS\/claude$/

export function claudeMacBundleVersion(realPath: string): string | undefined {
  const bundle = process.platform === 'darwin' && CLAUDE_MACOS_NATIVE_BUNDLE.exec(realPath)
  if (!bundle || bundle[1] !== join(homedir(), '.local/share/claude/versions')) {
    return undefined
  }
  return /^(\d+\.\d+\.\d+)@[\w.-]+$/.exec(bundle[2])?.[1]
}

function installDirectoriesToCheck(realPath: string, platform: NodeJS.Platform): readonly string[] {
  const claudeVersions =
    platform === 'darwin' ? CLAUDE_MACOS_NATIVE_BUNDLE.exec(realPath)?.[1] : undefined
  return claudeVersions ? [claudeVersions, `${claudeVersions}/bundles`] : [dirname(realPath)]
}

// A self-updater replaces the installed file, which takes write access to its folder. Homebrew
// keeps its own kegs writable only to itself, and Windows ACLs aren't what access() reads.
export async function unwritableInstallDirectory(
  realPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<string | undefined> {
  if (platform === 'win32' || managedElsewhere(realPath)) {
    return undefined
  }
  for (const directory of installDirectoriesToCheck(realPath, platform)) {
    const blocked = await access(directory, constants.W_OK).then(
      () => false,
      (error: NodeJS.ErrnoException) =>
        error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EROFS'
    )
    if (blocked) {
      return directory
    }
  }
  return undefined
}
