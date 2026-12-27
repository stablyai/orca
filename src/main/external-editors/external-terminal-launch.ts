import type { ChildProcess } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { ENV_VALUE_FLAGS } from '#shared/shell/launch/command-environment'
import { quotePowerShellLiteral } from '#shared/shell/launch/powershell-native-argument'
import type { ExternalTerminalHandoff } from '#shared/shell/opening/shell-open-types'
import { EXTERNAL_TERMINAL_CWD_PLACEHOLDER } from '#shared/terminal/external-terminal-settings'
import { getLauncherBaseName, hasMatchingOuterQuotes } from './editor-launcher-name'
import {
  buildShellCommandLaunchSpec,
  escapePathForShell,
  startExternalEditorProcess,
  type ExternalEditorShellLaunchSpec
} from './external-editor-launch'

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

function isTerminalLabelOption(launcher: string, option: string): boolean {
  if (launcher === 'wt') {
    return /^(?:-p|--profile|--title)$/i.test(option)
  }
  return (
    (option === '--title' &&
      ['alacritty', 'kitty', 'ghostty', 'gnome-terminal'].includes(launcher)) ||
    (option === '-T' && ['alacritty', 'kitty', 'gnome-terminal'].includes(launcher))
  )
}

// env -S reparses its value, so only accept known options followed by a named program.
function envProgramIndex(words: readonly string[], start: number): number {
  let index = start
  while (index < words.length) {
    const word = words[index]!
    if (ENV_VALUE_FLAGS.has(word)) {
      index += 2
    } else if (
      /^(?:-|--|-i|--ignore-environment|-v|--debug)$/.test(word) ||
      /^(?:-[uCP].+|--(?:unset|chdir)=|[A-Za-z_][A-Za-z0-9_]*=)/.test(word)
    ) {
      index++
    } else {
      const program = getLauncherBaseName(word)
      if (
        !program ||
        /[$%*?[]/.test(program) ||
        word.startsWith('-') ||
        word.includes(EXTERNAL_TERMINAL_CWD_PLACEHOLDER)
      ) {
        return -1
      }
      return index
    }
  }
  return -1
}

// Quoting for the outer shell cannot protect an argument that another shell reads as source.
function hasNestedCommand(words: readonly string[], launcher: string, pathValue: string): boolean {
  const lastPath = words.findLastIndex((word) => word.includes(EXTERNAL_TERMINAL_CWD_PLACEHOLDER))
  let terminalOptions: string | undefined = launcher
  let shell: 'cmd' | 'posix' | undefined
  for (let i = 0; i <= lastPath; i++) {
    const word = words[i]!
    if (terminalOptions && isTerminalLabelOption(terminalOptions, word)) {
      i++
      continue
    }
    if (word === '--' || word === '-e' || word === '--command') {
      terminalOptions = undefined
    }
    const name = getLauncherBaseName(word.replace(/^--(?:command|shell)=/, ''))
    if (name === 'env' || name === 'genv') {
      const program = envProgramIndex(words, i + 1)
      if (program < 0) {
        return true
      }
      terminalOptions = getLauncherBaseName(words[program]!)
      i = program - 1
      continue
    }
    if (
      name === 'pwsh' ||
      name === 'powershell' ||
      name === 'eval' ||
      (name === 'wt' && pathValue.includes(';'))
    ) {
      return true
    }
    if (name === 'cmd' || name === '%comspec%') {
      shell = 'cmd'
    } else if (/^(?:[a-z]*sh|nu|elvish|xonsh|\$\{?shell\}?)$/.test(name)) {
      shell = 'posix'
    }
    if (
      shell === 'posix' &&
      /^(?:[-+][a-z]*c[a-z]*|--(?:init-)?command)(?:$|=|\{cwd\})/i.test(word)
    ) {
      return true
    }
    if (shell === 'cmd' && /^\/[ck]/i.test(word)) {
      return !/^\/[ck] cd (?:\/d )?\{cwd\}$/i.test(words.slice(i).join(' '))
    }
  }
  return false
}

// PowerShell parses everything after -Command again, even when cmd or sh passed a single argument.
function resolveTerminalTemplate(
  template: string,
  words: string[],
  pathValue: string
): { template: string; argument: string } | null {
  const launcher = getLauncherBaseName(words[0] ?? '')
  if (!launcher || words[0]?.includes(EXTERNAL_TERMINAL_CWD_PLACEHOLDER)) {
    return null
  }
  if (launcher !== 'pwsh' && launcher !== 'powershell') {
    if (hasNestedCommand(words, launcher, pathValue)) {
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
  const args = template.slice(prefix.length)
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

function parseTerminalTemplate(
  template: string,
  platform: NodeJS.Platform
): { template: string; words: string[] } | null {
  const placeholder = EXTERNAL_TERMINAL_CWD_PLACEHOLDER
  const isPosix = platform !== 'win32'
  const words: string[] = []
  let word: string | null = null
  let result = ''
  let quote: '"' | "'" | null = null
  let index = 0

  while (index < template.length) {
    const ch = template[index]!
    if (quote === null && (ch === ' ' || ch === '\t')) {
      if (word !== null) {
        words.push(word)
        word = null
      }
      result += ch
      index++
      continue
    }
    word ??= ''
    if (isPosix && quote !== "'") {
      if (ch === '`' || template.startsWith('$(', index)) {
        return null
      }
      if (ch === '$' && isPlaceholderPrefixedAt(template, index + 1, placeholder)) {
        return null
      }
      if (template.startsWith('${', index)) {
        // Only simple parameter names have no nested quoting or expansion contexts.
        const parameter = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}/.exec(template.slice(index))
        if (!parameter) {
          return null
        }
        word += parameter[0]
        result += parameter[0]
        index += parameter[0].length
        continue
      }
      const next = template[index + 1]
      if (ch === '\\' && next && (quote === null || ['"', '\\', '`', '$', '\n'].includes(next))) {
        if (isPlaceholderPrefixedAt(template, index + 1, placeholder)) {
          return null
        }
        word += next
        result += ch + next
        index += 2
        continue
      }
    }
    if (quote === null) {
      if (/[&|;<>()]/.test(ch) || (!isPosix && ch === '^')) {
        return null
      }
      if (isPlaceholderPrefixedAt(template, index, placeholder)) {
        const quoted = ch === '"' || ch === "'"
        if (quoted && template[index + 1 + placeholder.length] !== ch) {
          return null
        }
        word += placeholder
        result += placeholder
        index += placeholder.length + (quoted ? 2 : 0)
        continue
      }
      if (ch === '"' || (isPosix && ch === "'")) {
        quote = ch
      } else {
        word += ch
      }
      result += ch
      index += 1
      continue
    }

    if (template.startsWith(placeholder, index)) {
      return null
    }
    if (ch === quote) {
      quote = null
    } else {
      word += ch
    }
    result += ch
    index += 1
  }

  if (word !== null) {
    words.push(word)
  }
  return quote === null ? { template: result, words } : null
}

/** Resolves an external terminal command template (with optional `{cwd}`) into a launch spec. */
export async function resolveExternalTerminalLaunchSpec(
  command: string | undefined,
  pathValue: string,
  options: {
    platform?: NodeJS.Platform
    fileExists?: (path: string) => boolean | Promise<boolean>
  } = {}
): Promise<ExternalEditorShellLaunchSpec | null> {
  const trimmed = command?.trim() ?? ''
  if (!trimmed || /[\r\n]/.test(trimmed)) {
    return null
  }
  const platform = options.platform ?? process.platform
  const fileExists = options.fileExists ?? isExistingFile
  if (platform === 'win32' && /[\r\n"]/.test(pathValue)) {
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
  const parsed = parseTerminalTemplate(template, platform)
  const resolved = parsed && resolveTerminalTemplate(parsed.template, parsed.words, pathValue)
  if (!resolved) {
    return null
  }
  const quotedPath = platform === 'win32' ? escapePathForShell(resolved.argument, platform) : '"$1"'
  const shellCommand = resolved.template.replaceAll(
    EXTERNAL_TERMINAL_CWD_PLACEHOLDER,
    () => quotedPath
  )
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

export function launchExternalTerminal(
  launchSpec: ExternalEditorShellLaunchSpec
): Promise<ExternalTerminalHandoff> {
  // Spawn synchronously after the final move and settings checks.
  const child = startExternalEditorProcess(launchSpec)
  return waitForExternalTerminalStart(child)
}
