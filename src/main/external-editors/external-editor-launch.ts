import { quotePosixShellUnlessPlain } from '../../shared/shell/launch/shell-argument-quoting'
import { spawn, type ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'
import {
  parseWindowsCommandLine,
  quoteWindowsCmdArgument,
  validateWindowsCmdArguments
} from '@orca/process-host/windows-command-line'
import { existsSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import {
  isCursorLauncherExecutable,
  isVsCodeLauncherExecutable
} from '../../shared/editor/launch/remote-ssh-editor-launcher'
import {
  expandLeadingHome,
  resolveCliCommand
} from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { envWithoutAppImageRuntime } from '../pty/shell-startup/appimage-terminal-env'
import {
  getLauncherBaseName,
  hasMatchingOuterQuotes,
  stripMatchingQuotes
} from './editor-launcher-name'
import {
  isJetBrainsConsoleShim,
  resolveColocatedJetBrainsGuiExecutable
} from './jetbrains-windows-gui-launchers'
import { findBundledEditorCli } from './editor-bundled-cli-paths'
import { showWindowsGuiExecutableWindow } from './windows-gui-executable'
import { waitForEditorStart } from './external-editor-start'
import {
  getCmdExePath,
  getSpawnArgsForWindows
} from '../../shared/shell/launch/windows-batch-spawn'

export const EXTERNAL_EDITOR_CLI_COMMAND = 'code'
const WINDOWS_CONSOLE_EDITORS = new Set(['nvim', 'vim'])

export type ExternalEditorExecutableLaunchSpec = {
  kind: 'executable'
  hideWindowsConsole: boolean
  /** Detach Windows GUI shims via start /B only when required; start re-parses quoted argv. */
  detachedGui?: boolean
  spawnCmd: string
  spawnArgs: string[]
}

export type ExternalEditorShellLaunchSpec = {
  kind: 'shell'
  hideWindowsConsole: boolean
  spawnCmd: string
  spawnArgs: string[]
  windowsVerbatimArguments?: boolean
}

export type ExternalEditorLaunchSpec =
  | ExternalEditorExecutableLaunchSpec
  | ExternalEditorShellLaunchSpec

type EditorTargetOptions = {
  /** The file's `\\wsl.localhost` form, when the target is its Windows drive path. */
  wslSharePath?: string
  targetIsDirectory?: boolean
}

function escapeWindowsPathForShell(pathValue: string): string {
  return /^[a-zA-Z0-9_./@:\\-]+$/.test(pathValue) ? pathValue : quoteWindowsCmdArgument(pathValue)
}

export function escapePathForShell(pathValue: string, platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? escapeWindowsPathForShell(pathValue)
    : quotePosixShellUnlessPlain(pathValue)
}

function isWindowsExecutablePath(command: string): boolean {
  return win32.isAbsolute(command) && /\.(?:cmd|exe|bat|com)$/i.test(command)
}

function resolveDirectExecutablePath(
  command: string,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean,
  homePath?: string
): string | null {
  const rawUnquoted = stripMatchingQuotes(command)
  const unquoted = expandLeadingHome(rawUnquoted, platform, homePath)
  if (!/[\\/]/.test(unquoted)) {
    return null
  }
  const isAbsolutePath =
    platform === 'win32' ? win32.isAbsolute(unquoted) : posix.isAbsolute(unquoted)
  if (!isAbsolutePath) {
    return null
  }
  if (!/\s/.test(rawUnquoted) || hasMatchingOuterQuotes(command)) {
    return unquoted
  }
  // An unquoted path with spaces may be a command with arguments (`~/bin/code.cmd --wait C:\tmp\test.exe`), so the file must exist.
  const expandedHome = unquoted !== rawUnquoted
  const isDirectPath =
    platform === 'win32' && !expandedHome ? isWindowsExecutablePath(unquoted) : fileExists(unquoted)
  return isDirectPath ? unquoted : null
}

function shouldShowWindowsConsole(
  command: string,
  platform: NodeJS.Platform,
  options: { shellCommand?: boolean } = {}
): boolean {
  return platform === 'win32' && WINDOWS_CONSOLE_EDITORS.has(getLauncherBaseName(command, options))
}

function buildExecutableArgs(
  editorCommand: string,
  pathValue: string,
  platform: NodeJS.Platform,
  targetOptions: EditorTargetOptions
): string[] {
  const isCursor = isCursorLauncherExecutable(editorCommand)
  const targetArgs = buildWslRemoteTargetArgs(
    editorCommand,
    pathValue,
    platform,
    isCursor,
    targetOptions
  )
  // Cursor may reuse the last workbench; a new window preserves this workspace target.
  return isCursor ? ['--new-window', ...targetArgs] : targetArgs
}

function buildWslRemoteTargetArgs(
  editorCommand: string,
  pathValue: string,
  platform: NodeJS.Platform,
  isCursor: boolean,
  { wslSharePath = pathValue, targetIsDirectory }: EditorTargetOptions
): string[] {
  if (platform !== 'win32' || !(isCursor || isVsCodeLauncherExecutable(editorCommand))) {
    return [pathValue]
  }
  const wslPath = parseWslUncPath(wslSharePath)
  // Both editors interpret WSL UNC paths as local Windows folders without --remote.
  if (!wslPath) {
    return [pathValue]
  }
  const { distro, linuxPath } = wslPath
  const remoteArgs = ['--remote', `wsl+${distro}`]
  // Editors never stat a remote path: a dot in its name means file, anything else means folder.
  const looksLikeFile = posix.basename(linuxPath).includes('.')
  if (targetIsDirectory === true && looksLikeFile && !linuxPath.endsWith('/')) {
    return [...remoteArgs, `${linuxPath}/`]
  }
  // --goto rejects or misreads a path containing a colon.
  if (targetIsDirectory === false && !looksLikeFile && !linuxPath.includes(':')) {
    return [...remoteArgs, '--goto', linuxPath]
  }
  return [...remoteArgs, linuxPath]
}

function isCompoundShellCommand(command: string): boolean {
  return /\s/.test(command)
}

function preferJetBrainsGuiExecutable(
  editorCommand: string,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean
): string {
  if (platform !== 'win32') {
    return editorCommand
  }
  return resolveColocatedJetBrainsGuiExecutable(editorCommand, fileExists) ?? editorCommand
}

function resolveEditorCliCommand(
  command: string,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean,
  homePath?: string
): string {
  const expanded = expandLeadingHome(command, platform, homePath)
  if (expanded !== command) {
    return expanded
  }
  const resolved = resolveCliCommand(command, { platform, homePath })
  return resolved === command
    ? (findBundledEditorCli(command, platform, fileExists) ?? command)
    : resolved
}

function resolveSimpleEditorCommand(
  command: string,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean,
  homePath?: string
): string {
  return preferJetBrainsGuiExecutable(
    resolveEditorCliCommand(command, platform, fileExists, homePath),
    platform,
    fileExists
  )
}

function buildExecutableLaunchSpec(
  editorCommand: string,
  pathValue: string,
  platform: NodeJS.Platform,
  targetOptions: EditorTargetOptions
): ExternalEditorExecutableLaunchSpec {
  const spec: ExternalEditorExecutableLaunchSpec = {
    kind: 'executable',
    hideWindowsConsole: !shouldShowWindowsConsole(editorCommand, platform),
    spawnCmd: editorCommand,
    spawnArgs: buildExecutableArgs(editorCommand, pathValue, platform, targetOptions)
  }
  if (spec.hideWindowsConsole && isJetBrainsConsoleShim(editorCommand, platform)) {
    spec.detachedGui = true
  }
  return spec
}

/** Lets the shell expand a leading `~`: sh ignores a quoted one and cmd ignores every one. */
function exposeLeadingHomeToShell(command: string, platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? command.replace(/^~([\\/]\S*)/, '"~$1"').replace(/^"~(?=[\\/])/, '"%USERPROFILE%')
    : command.replace(/^(["'])~\//, '~/$1')
}

const EDITOR_STANDALONE_FLAG =
  /^(?:-[nrw]+|--(?:new-window|reuse-window|wait|verbose|(?:disable|skip|no)-(?!extension$)[\w-]+))$/
// These change how the target is read, or (--transient) drop the installed WSL extension.
const EDITOR_LOCAL_TARGET_FLAG = /^--(?:add|diff|goto|merge|remote|remove|transient)(?:=|$)/

function canAppendWslRemote(command: string): boolean {
  // cmd counts double quotes for shell operators, but the editor receives parsed arguments.
  if (
    /[\r\n]/.test(command) ||
    command.split('"').some((part, index) => index % 2 === 0 && /[&|;<>]/.test(part))
  ) {
    return false
  }
  const args = parseWindowsCommandLine(command).slice(1)
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (EDITOR_STANDALONE_FLAG.test(arg)) {
      continue
    }
    if (!/^--[^-]/.test(arg) || EDITOR_LOCAL_TARGET_FLAG.test(arg)) {
      return false
    }
    if (!arg.includes('=')) {
      // Any other flag needs its own value, or it would take the target as its value.
      index += 1
      if (index === args.length || args[index].startsWith('-')) {
        return false
      }
    }
  }
  return true
}

function buildShellLaunchSpec(
  command: string,
  pathValue: string,
  platform: NodeJS.Platform,
  targetOptions: EditorTargetOptions
): ExternalEditorLaunchSpec {
  let targetArgs = [pathValue]
  if (platform === 'win32' && canAppendWslRemote(command)) {
    const launcher = getLauncherBaseName(command, { shellCommand: true })
    targetArgs = buildWslRemoteTargetArgs(
      launcher,
      pathValue,
      platform,
      isCursorLauncherExecutable(launcher),
      targetOptions
    )
  }
  if (platform === 'win32') {
    validateWindowsCmdArguments(targetArgs)
  }
  const target = targetArgs.map((arg) => escapePathForShell(arg, platform)).join(' ')
  const shellCommand = `${exposeLeadingHomeToShell(command, platform)} ${target}`
  return buildShellCommandLaunchSpec(shellCommand, platform, {
    hideWindowsConsole: !shouldShowWindowsConsole(command, platform, { shellCommand: true })
  })
}

export function buildShellCommandLaunchSpec(
  shellCommand: string,
  platform: NodeJS.Platform,
  options: { hideWindowsConsole: boolean }
): ExternalEditorShellLaunchSpec {
  if (platform === 'win32') {
    // Do not wrap shell commands in start: it consumes quoted titles and can leave cmd /K running.
    return {
      kind: 'shell',
      hideWindowsConsole: options.hideWindowsConsole,
      spawnCmd: getCmdExePath(),
      // cmd does not understand Node's backslash quote escaping; /v:off disables delayed !VAR! expansion and /s strips only these outer quotes.
      spawnArgs: ['/d', '/v:off', '/s', '/c', `"${shellCommand}"`],
      windowsVerbatimArguments: true
    }
  }
  return {
    kind: 'shell',
    hideWindowsConsole: true,
    spawnCmd: '/bin/sh',
    spawnArgs: ['-c', shellCommand]
  }
}

export function resolveExternalEditorLaunchSpec(
  command: string | undefined,
  pathValue: string,
  options: {
    platform?: NodeJS.Platform
    fileExists?: (path: string) => boolean
    homePath?: string
  } & EditorTargetOptions = {}
): ExternalEditorLaunchSpec {
  const platform = options.platform ?? process.platform
  const fileExists = options.fileExists ?? existsSync
  const trimmed = command?.trim() || EXTERNAL_EDITOR_CLI_COMMAND

  const directExecutable = resolveDirectExecutablePath(
    trimmed,
    platform,
    fileExists,
    options.homePath
  )
  if (directExecutable) {
    // Upgrade explicit JetBrains paths to a colocated GUI executable, just like PATH-resolved names.
    return buildExecutableLaunchSpec(
      preferJetBrainsGuiExecutable(directExecutable, platform, fileExists),
      pathValue,
      platform,
      options
    )
  }

  if (isCompoundShellCommand(trimmed)) {
    return buildShellLaunchSpec(trimmed, pathValue, platform, options)
  }

  return buildExecutableLaunchSpec(
    resolveSimpleEditorCommand(trimmed, platform, fileExists, options.homePath),
    pathValue,
    platform,
    options
  )
}

/** The executable a remote launch would spawn; null for compound shell commands, which carry no single launcher. */
export function resolveExternalEditorExecutable(
  command: string | undefined,
  options: {
    platform?: NodeJS.Platform
    fileExists?: (path: string) => boolean
    homePath?: string
  } = {}
): string | null {
  const platform = options.platform ?? process.platform
  const fileExists = options.fileExists ?? existsSync
  const trimmed = command?.trim() || EXTERNAL_EDITOR_CLI_COMMAND
  const directExecutable = resolveDirectExecutablePath(
    trimmed,
    platform,
    fileExists,
    options.homePath
  )
  if (directExecutable) {
    return directExecutable
  }
  return isCompoundShellCommand(trimmed)
    ? null
    : resolveEditorCliCommand(trimmed, platform, fileExists, options.homePath)
}

export function startExternalEditorProcess(launchSpec: ExternalEditorLaunchSpec): ChildProcess {
  const detachedOptions = {
    detached: true,
    stdio: 'ignore',
    // AppImage exports ARGV0, APPDIR, and mount PATH entries that editor shells must not inherit.
    env: process.platform === 'linux' ? envWithoutAppImageRuntime(process.env) : undefined
  } as const
  if (launchSpec.kind === 'shell') {
    const { spawnCmd, spawnArgs, hideWindowsConsole, windowsVerbatimArguments } = launchSpec
    return hideWindowsConsole
      ? spawnProcess({
          program: spawnCmd,
          args: spawnArgs,
          windowsVerbatimArguments,
          ...detachedOptions
        })
      : spawn(spawnCmd, spawnArgs, {
          ...detachedOptions,
          windowsHide: false,
          windowsVerbatimArguments
        })
  }
  if (launchSpec.hideWindowsConsole && !launchSpec.detachedGui) {
    // process-host preserves quoting for batch launchers and arguments containing spaces.
    return spawnProcess({
      program: launchSpec.spawnCmd,
      args: launchSpec.spawnArgs,
      ...detachedOptions
    })
  }
  const { spawnCmd, spawnArgs } = getSpawnArgsForWindows(
    launchSpec.spawnCmd,
    launchSpec.spawnArgs,
    {
      detachedGui: launchSpec.detachedGui === true
    }
  )
  if (!launchSpec.hideWindowsConsole) {
    // process-host hides consoles; Windows terminal editors need a visible console, GUI apps a visible first window.
    return spawn(spawnCmd, spawnArgs, { ...detachedOptions, windowsHide: false })
  }
  return spawnProcess({ program: spawnCmd, args: spawnArgs, ...detachedOptions })
}

export async function launchExternalEditor(launchSpec: ExternalEditorLaunchSpec): Promise<void> {
  const child = startExternalEditorProcess(await showWindowsGuiExecutableWindow(launchSpec))
  await waitForEditorStart(child, launchSpec.kind === 'shell' && process.platform !== 'win32')
}
