import type { ChildProcess } from 'node:child_process'
import { EXTERNAL_TERMINAL_CWD_PLACEHOLDER } from '#shared/terminal/external-terminal-settings'
import { getLauncherBaseName } from './editor-launcher-name'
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

/**
 * Substitutes `{cwd}` only in unquoted positions or standalone `"{cwd}"` / `'{cwd}'` tokens.
 * Rejects `{cwd}` embedded inside an enclosing quote string (e.g. `"--dir={cwd}"`), where
 * POSIX single-quoting would stay literal inside double quotes and allow command substitution.
 */
function substituteCwdPlaceholderSafely(template: string, quotedPath: string): string | null {
  const placeholder = EXTERNAL_TERMINAL_CWD_PLACEHOLDER
  let result = ''
  let quote: '"' | "'" | null = null
  let index = 0

  while (index < template.length) {
    const ch = template[index]!
    if (quote === null) {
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
      if (ch === '"' || ch === "'") {
        quote = ch
      }
      result += ch
      index += 1
      continue
    }

    if (quote === '"' && ch === '\\' && index + 1 < template.length) {
      result += ch + template[index + 1]!
      index += 2
      continue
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
export function resolveExternalTerminalLaunchSpec(
  command: string | undefined,
  pathValue: string,
  options: { platform?: NodeJS.Platform } = {}
): ExternalEditorLaunchSpec | null {
  const trimmed = command?.trim() ?? ''
  if (!trimmed) {
    return null
  }
  const platform = options.platform ?? process.platform
  const quotedPath = escapePathForShell(pathValue, platform)
  const shellCommand = trimmed.includes(EXTERNAL_TERMINAL_CWD_PLACEHOLDER)
    ? substituteCwdPlaceholderSafely(trimmed, quotedPath)
    : `${trimmed} ${quotedPath}`
  if (shellCommand === null) {
    return null
  }
  return buildShellCommandLaunchSpec(shellCommand, platform, {
    hideWindowsConsole: shouldHideWindowsTerminalConsole(trimmed, platform, true)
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
