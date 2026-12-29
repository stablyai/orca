// The user's own agent CLI on this host, as a new chat finds it; never Orca's copy.

import { access, readFile, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, delimiter, isAbsolute, join, win32 } from 'node:path'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { hasExplicitTuiLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  packagedCommandFile,
  resolvePackagedCmdFile
} from '../../shared/shell/command-resolution/packaged-command-file'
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
  dshDesktop?: { archive?: string }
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

export function resolveWindowsDshShim(
  path: string,
  contents: string
): Pick<OwnAgentCli, 'realPath' | 'dshDesktop'> {
  const realPath = resolvePackagedCmdFile(path, contents)
  if (/\\resources\\runtime\\cli\\bin\\dsh\.cmd$/i.test(path)) {
    return { realPath, dshDesktop: {} }
  }
  if (realPath !== path || contents.length > 8192) {
    return { realPath }
  }
  const lines = contents.trim().split(/\r?\n/)
  if (
    lines.length !== 3 ||
    !/^@echo off$/i.test(lines[0]!.trim()) ||
    !/^set "ELECTRON_RUN_AS_NODE=1"$/i.test(lines[1]!.trim())
  ) {
    return { realPath }
  }
  const launch = /^"([a-z]:\\[^"<>|:*?%!\r\n]*)\\DeepSeek Harness\.exe"\s+"([^"]+)"\s+%\*$/i.exec(
    lines[2]!.trim()
  )
  const root = launch?.[1]
  if (!root || root.includes('/') || win32.normalize(root) !== root) {
    return { realPath }
  }
  const archive = win32.join(root, 'resources', 'app.asar')
  const entry = win32.join(archive, 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
  return launch?.[2]?.toLowerCase() === entry.toLowerCase()
    ? { realPath, dshDesktop: { archive } }
    : { realPath }
}

async function resolvePackagedAgentCommand(
  agent: AgentCliUpdateAgent,
  program: string,
  realPath: string | null
): Promise<{ realPath: string | null; dshDesktop?: OwnAgentCli['dshDesktop'] }> {
  if (agent === 'dsh' && process.platform === 'win32' && realPath && /\.cmd$/i.test(realPath)) {
    const contents = await readFile(realPath, 'utf8').catch(() => '')
    return resolveWindowsDshShim(realPath, contents)
  }
  return { realPath: await packagedCommandFile(program, realPath) }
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
  let realPath = volta && (await packagedCommandFile(volta.target))
  let dshDesktop: OwnAgentCli['dshDesktop']
  if (!realPath && programRealPath && isMiseShim(program, programRealPath, env)) {
    const target = await miseShimTarget(program, await findMise(), env)
    realPath = target ? await packagedCommandFile(target) : programRealPath
  } else if (!realPath) {
    const resolved = await resolvePackagedAgentCommand(agent, program, programRealPath)
    realPath = resolved.realPath
    dshDesktop = resolved.dshDesktop
  }
  // Orca's own copies live in its data folder and update without asking.
  if (
    !realPath ||
    isPathInsideOrEqual(join(getProfileUserDataPath(), 'agent-runtimes'), realPath)
  ) {
    return null
  }
  const unwritableDirectory = await unwritableInstallDirectory(realPath)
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
        )) ?? (await systemPackageOf(realPath))))
  const packageManager = await agentCliPackageManager(program, realPath, env)
  const windowsNpmPrefix = windowsNpmPrefixOf(programRealPath, realPath)
  return {
    program,
    realPath,
    ...(dshDesktop ? { dshDesktop } : {}),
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
