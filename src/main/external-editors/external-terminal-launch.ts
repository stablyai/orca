import type { ChildProcess } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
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

/**
 * Substitutes `{cwd}` only in unquoted positions or standalone `"{cwd}"` / `'{cwd}'` tokens.
 * Rejects `{cwd}` embedded inside quotes or unsafe POSIX shell contexts (backticks, escaped
 * opening quotes, `$'...'` prefixes, arithmetic/nested double-quoted expansions) so a crafted
 * workspace folder name cannot trigger shell command substitution.
 */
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
        if (
          ch === '$' &&
          (template.startsWith('$((', index) ||
            isPlaceholderPrefixedAt(template, index + 1, placeholder))
        ) {
          return null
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
      if (ch === '`' || template.startsWith('$(', index) || template.startsWith('${', index)) {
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
  if (!trimmed) {
    return null
  }
  const platform = options.platform ?? process.platform
  const fileExists = options.fileExists ?? isExistingFile
  const quotedPath = escapePathForShell(pathValue, platform)
  const hasPlaceholder = trimmed.includes(EXTERNAL_TERMINAL_CWD_PLACEHOLDER)
  const commandPrefix =
    !hasPlaceholder && (await isUnquotedDirectExecutablePath(trimmed, platform, fileExists))
      ? escapePathForShell(trimmed, platform)
      : trimmed
  const shellCommand = hasPlaceholder
    ? substituteCwdPlaceholderSafely(trimmed, quotedPath, platform)
    : `${commandPrefix} ${quotedPath}`
  if (shellCommand === null) {
    return null
  }
  return buildShellCommandLaunchSpec(shellCommand, platform, {
    hideWindowsConsole: shouldHideWindowsTerminalConsole(commandPrefix, platform, true)
  })
}

function waitForExternalTerminalStart(
  child: ChildProcess,
  observeEarlyExit: boolean
): Promise<void> {
  return new Promise<void>((resolvePromise, rejectPromise) => {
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
        settle(resolvePromise)
        return
      }
      settle(() => rejectPromise(new Error(`External terminal exited with code ${code ?? 'null'}`)))
    }
    const onSpawn = (): void => {
      child.unref()
      if (!observeEarlyExit) {
        settle(resolvePromise)
        return
      }
      child.once('exit', onExit)
      graceTimer = setTimeout(() => settle(resolvePromise), TERMINAL_EARLY_EXIT_GRACE_MS)
    }
    child.once('error', onError)
    child.once('spawn', onSpawn)
  })
}

export async function launchExternalTerminal(launchSpec: ExternalEditorLaunchSpec): Promise<void> {
  const child = startExternalEditorProcess(await showWindowsGuiExecutableWindow(launchSpec))
  await waitForExternalTerminalStart(child, launchSpec.kind === 'shell')
}
