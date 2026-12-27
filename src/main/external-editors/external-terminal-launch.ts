import type { ChildProcess } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { quotePowerShellLiteral } from '#shared/shell/launch/powershell-native-argument'
import type { ExternalTerminalHandoff } from '#shared/shell/opening/shell-open-types'
import { EXTERNAL_TERMINAL_CWD_PLACEHOLDER } from '#shared/terminal/external-terminal-settings'
import { getLauncherBaseName, hasMatchingOuterQuotes } from './editor-launcher-name'
import {
  buildShellCommandLaunchSpec,
  escapePathForShell,
  startExternalEditorProcess,
  type ExternalEditorLaunchSpec
} from './external-editor-launch'
import { showWindowsGuiExecutableWindow } from './windows-gui-executable'

const WINDOWS_CONSOLE_TERMINALS = new Set(['cmd', 'powershell', 'pwsh', 'bash', 'wsl'])
const TERMINAL_EARLY_EXIT_GRACE_MS = 1_500

function shouldHideWindowsTerminalConsole(
  command: string,
  platform: NodeJS.Platform,
  shellCommand: boolean
): boolean {
  if (platform !== 'win32') {
    return true
  }
  return !WINDOWS_CONSOLE_TERMINALS.has(getLauncherBaseName(command, { shellCommand }))
}

async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

function isWindowsExecutablePath(command: string): boolean {
  return (
    win32.isAbsolute(command) &&
    /\.(?:cmd|exe|bat|com)$/i.test(command) &&
    !/["<>|?*]/.test(command) &&
    !/\.(?:cmd|exe|bat|com)\s/i.test(command)
  )
}

async function isUnquotedDirectExecutablePath(
  command: string,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean | Promise<boolean>
): Promise<boolean> {
  if (hasMatchingOuterQuotes(command)) {
    return false
  }
  const isAbsolutePath =
    platform === 'win32' ? win32.isAbsolute(command) : posix.isAbsolute(command)
  if (!isAbsolutePath) {
    return false
  }
  if (platform === 'win32' && isWindowsExecutablePath(command)) {
    return true
  }
  return await fileExists(command)
}

function isPlaceholderPrefixedAt(template: string, index: number, placeholder: string): boolean {
  return (
    template.startsWith(placeholder, index) ||
    template.startsWith(`"${placeholder}`, index) ||
    template.startsWith(`'${placeholder}`, index)
  )
}

// PowerShell parses everything after -Command again, even when cmd or sh passed a single argument.
function resolveTerminalTemplate(
  template: string,
  pathValue: string
): { template: string; argument: string } | null {
  const launcher = getLauncherBaseName(template, { shellCommand: true })
  if (launcher !== 'pwsh' && launcher !== 'powershell') {
    const prefix = template.slice(0, template.lastIndexOf(EXTERNAL_TERMINAL_CWD_PLACEHOLDER))
    // Windows Terminal also accepts PowerShell as a profile name, and treats semicolons as commands.
    const command =
      launcher === 'wt'
        ? prefix.replace(/\s(?:-p|--profile|--title)\s+(?:"[^"]*"|[^\s"]+)/gi, ' ')
        : prefix
    if (
      (launcher === 'wt' && pathValue.includes(';')) ||
      /(?:^|[\s"'\\/&|;])(?:pwsh|powershell)(?:\.exe)?(?=["'\s]|$)/i.test(command) ||
      /(?:^|[\s"'\\/])(?:[a-z]*sh|cmd)(?:\.exe)?["']?\s+(?:-[a-z]*c|\/[ck])\s+["']?$/i.test(command)
    ) {
      return null
    }
    return { template, argument: pathValue }
  }
  const prefix =
    /^(?:"[^"]+"|'[^']+'|\S+)\s+(?:-(?:NoExit|NoProfile|NoLogo|NonInteractive)\s+)*/i.exec(
      template
    )?.[0]
  if (!prefix) {
    return null
  }
  const args = template
    .slice(prefix.length)
    .replace(/"\{cwd\}"|'\{cwd\}'/g, EXTERNAL_TERMINAL_CWD_PLACEHOLDER)
  if (
    (/^-(?:File|f)\s+/i.test(args) && !/[;&|]/.test(args)) ||
    /^-(?:WorkingDirectory|wd)\s+\{cwd\}$/i.test(args)
  ) {
    return { template, argument: pathValue }
  }
  if (args === EXTERNAL_TERMINAL_CWD_PLACEHOLDER && launcher === 'pwsh') {
    return { template: `${prefix}-WorkingDirectory {cwd}`, argument: pathValue }
  }
  if (/^-(?:Command|c)\s+Set-Location\s+(?:-LiteralPath\s+)?\{cwd\}$/i.test(args)) {
    return {
      template: `${prefix}-Command Set-Location -LiteralPath {cwd}`,
      argument: quotePowerShellLiteral(pathValue)
    }
  }
  return null
}

function substituteCwdPlaceholderSafely(
  template: string,
  quotedPath: string,
  platform: NodeJS.Platform
): string | null {
  const placeholder = EXTERNAL_TERMINAL_CWD_PLACEHOLDER
  const isPosix = platform !== 'win32'
  let result = ''
  let quote: '"' | "'" | null = null
  let index = 0

  while (index < template.length) {
    const ch = template[index]!
    if (isPosix && quote !== "'" && ch === '$') {
      if (
        template.startsWith('$(', index) ||
        isPlaceholderPrefixedAt(template, index + 1, placeholder)
      ) {
        return null
      }
      if (template.startsWith('${', index)) {
        // Only simple parameter names have no nested quoting or expansion contexts.
        const parameter = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}/.exec(template.slice(index))
        if (!parameter) {
          return null
        }
        result += parameter[0]
        index += parameter[0].length
        continue
      }
    }
    if (quote === null) {
      if (isPosix) {
        if (ch === '`') {
          return null
        }
        if (ch === '\\') {
          if (isPlaceholderPrefixedAt(template, index + 1, placeholder)) {
            return null
          }
          if (index + 1 < template.length) {
            result += ch + template[index + 1]!
            index += 2
            continue
          }
        }
      }
      if (template.startsWith(`"${placeholder}"`, index)) {
        result += quotedPath
        index += placeholder.length + 2
        continue
      }
      if (template.startsWith(`'${placeholder}'`, index)) {
        result += quotedPath
        index += placeholder.length + 2
        continue
      }
      if (template.startsWith(placeholder, index)) {
        result += quotedPath
        index += placeholder.length
        continue
      }
      if (ch === '"' || (isPosix && ch === "'")) {
        quote = ch
      }
      result += ch
      index += 1
      continue
    }

    if (quote === '"' && isPosix) {
      if (ch === '\\' && index + 1 < template.length) {
        const next = template[index + 1]!
        if (next === '"' || next === '\\' || next === '`' || next === '$' || next === '\n') {
          result += ch + next
          index += 2
          continue
        }
      }
      if (ch === '`') {
        return null
      }
    }
    if (template.startsWith(placeholder, index)) {
      return null
    }
    if (ch === quote) {
      quote = null
    }
    result += ch
    index += 1
  }

  return quote === null ? result : null
}

/** Resolves an external terminal command template (with optional `{cwd}`) into a launch spec. */
export async function resolveExternalTerminalLaunchSpec(
  command: string | undefined,
  pathValue: string,
  options: {
    platform?: NodeJS.Platform
    fileExists?: (path: string) => boolean | Promise<boolean>
  } = {}
): Promise<ExternalEditorLaunchSpec | null> {
  const trimmed = command?.trim() ?? ''
  if (!trimmed || /[\r\n]/.test(trimmed)) {
    return null
  }
  const platform = options.platform ?? process.platform
  const fileExists = options.fileExists ?? isExistingFile
  if (platform === 'win32' && (/[\r\n"]/.test(pathValue) || /\^["']?\{cwd\}/.test(trimmed))) {
    return null
  }
  const hasPlaceholder = trimmed.includes(EXTERNAL_TERMINAL_CWD_PLACEHOLDER)
  const commandPrefix =
    !hasPlaceholder && (await isUnquotedDirectExecutablePath(trimmed, platform, fileExists))
      ? escapePathForShell(trimmed, platform)
      : trimmed
  const template = hasPlaceholder
    ? trimmed
    : `${commandPrefix} ${EXTERNAL_TERMINAL_CWD_PLACEHOLDER}`
  const resolved = resolveTerminalTemplate(template, pathValue)
  if (!resolved) {
    return null
  }
  const shellCommand = substituteCwdPlaceholderSafely(
    resolved.template,
    platform === 'win32' ? escapePathForShell(resolved.argument, platform) : '"$1"',
    platform
  )
  if (shellCommand === null) {
    return null
  }
  const spec = buildShellCommandLaunchSpec(shellCommand, platform, {
    hideWindowsConsole: shouldHideWindowsTerminalConsole(commandPrefix, platform, true)
  })
  if (platform !== 'win32') {
    spec.spawnArgs.push('orca-external-terminal', resolved.argument)
  }
  return spec
}

function waitForExternalTerminalStart(child: ChildProcess): Promise<ExternalTerminalHandoff> {
  return new Promise<ExternalTerminalHandoff>((resolvePromise, rejectPromise) => {
    let settled = false
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    const cleanup = (): void => {
      clearTimeout(graceTimer)
      child.off('error', onError)
      child.off('spawn', onSpawn)
      child.off('exit', onExit)
    }
    const settle = (callback: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      callback()
    }
    const onError = (error: Error): void => {
      settle(() => rejectPromise(error))
    }
    const onExit = (code: number | null): void => {
      // Immediate exit code 0 is normal for launchers like `open -a` or `wt`; non-zero means launch failed.
      if (code === 0) {
        settle(() => resolvePromise('accepted'))
        return
      }
      settle(() => rejectPromise(new Error(`External terminal exited with code ${code ?? 'null'}`)))
    }
    const onSpawn = (): void => {
      child.unref()
      child.once('exit', onExit)
      graceTimer = setTimeout(
        () => settle(() => resolvePromise('running')),
        TERMINAL_EARLY_EXIT_GRACE_MS
      )
    }
    child.once('error', onError)
    child.once('spawn', onSpawn)
  })
}

export async function launchExternalTerminal(
  launchSpec: ExternalEditorLaunchSpec
): Promise<ExternalTerminalHandoff> {
  const child = startExternalEditorProcess(await showWindowsGuiExecutableWindow(launchSpec))
  return waitForExternalTerminalStart(child)
}
