import {
  isPowerShellProcess,
  isShellProcess
} from '#shared/agent-status/process/shell-process-detection'
import { expandHomePrefix } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { wrapTerminalBracketedPasteText } from '#shared/terminal/input/terminal-bracketed-paste-text'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'

type ForegroundFlags = {
  shellInFrontByPaint: boolean
  attributedPaint: boolean
}

const SHELL_OPTIONS_WITH_ARG = new Set(['--rcfile', '--init-file', '-O', '-o', '+O', '+o'])

type ShellOptionTokenKind =
  | 'double-dash'
  | 'arg-option'
  | 'long-option'
  | 'c-cluster'
  | 'flag'
  | 'operand'

function isFishProcessName(processName: string): boolean {
  const leaf = processName.trim().split(/[\\/]/).pop()?.toLowerCase() ?? ''
  return leaf === 'fish' || leaf === '-fish' || leaf === 'fish.exe'
}

function isFishInitCommandOption(token: string): boolean {
  if (
    token === '--init-command' ||
    token.startsWith('--init-command=') ||
    token === '--command' ||
    token.startsWith('--command=')
  ) {
    return true
  }
  return (
    token.startsWith('-') &&
    !token.startsWith('--') &&
    token.length > 1 &&
    token.slice(1).includes('C')
  )
}

function classifyShellOptionToken(token: string, isFish = false): ShellOptionTokenKind {
  if (isFish && isFishInitCommandOption(token)) {
    // Fish -C / --init-command and --command run code and then open an interactive prompt.
    return 'c-cluster'
  }
  if (token === '--') {
    return 'double-dash'
  }
  if (SHELL_OPTIONS_WITH_ARG.has(token)) {
    return 'arg-option'
  }
  if (token.startsWith('--')) {
    return 'long-option'
  }
  if (token.startsWith('-') && token.length > 1) {
    // Short clusters with 'c' (command string), 's' (stdin), or fish 'C' (init command) have no script operand.
    return /[cs]/.test(token.slice(1)) ? 'c-cluster' : 'flag'
  }
  if (token.startsWith('+')) {
    return 'flag'
  }
  return 'operand'
}

type PowerShellParamKind = 'file' | 'refuse' | 'value' | 'flag'

const POWERSHELL_PARAMS: { name: string; kind: PowerShellParamKind }[] = [
  { name: 'File', kind: 'file' },
  { name: 'Command', kind: 'refuse' },
  { name: 'EncodedCommand', kind: 'refuse' },
  // -NoExit keeps the shell open at a prompt after the script returns while argv still names the script.
  { name: 'NoExit', kind: 'refuse' },
  { name: 'ExecutionPolicy', kind: 'value' },
  { name: 'ConfigurationName', kind: 'value' },
  { name: 'WorkingDirectory', kind: 'value' },
  { name: 'WindowStyle', kind: 'value' },
  { name: 'InputFormat', kind: 'value' },
  { name: 'OutputFormat', kind: 'value' },
  { name: 'PSConsoleFile', kind: 'value' },
  { name: 'SettingsFile', kind: 'value' },
  { name: 'NoLogo', kind: 'flag' },
  { name: 'NoProfile', kind: 'flag' },
  { name: 'NonInteractive', kind: 'flag' },
  { name: 'MTA', kind: 'flag' },
  { name: 'STA', kind: 'flag' },
  { name: 'IgnoreProfileLoadExceptions', kind: 'flag' }
]

function isPowerShellParamToken(token: string): boolean {
  if (token.startsWith('-') && token.length > 1) {
    return true
  }
  // Windows PowerShell accepts /Param; a POSIX absolute path (/tmp/wrapper.ps1) has another '/'.
  return /^\/[A-Za-z]+(?::.*)?$/.test(token)
}

function resolvePowerShellParam(token: string): {
  kind: PowerShellParamKind | 'unknown' | 'ambiguous'
  hasInlineValue: boolean
} {
  const raw = token.slice(1)
  const sepIdx = raw.search(/[:=]/)
  const prefix = (sepIdx === -1 ? raw : raw.slice(0, sepIdx)).toLowerCase()
  const hasInlineValue = sepIdx !== -1
  if (prefix === 'c') {
    // PowerShell accepts -c for -Command.
    return { kind: 'refuse', hasInlineValue }
  }
  const exact = POWERSHELL_PARAMS.filter((entry) => entry.name.toLowerCase() === prefix)
  const candidates =
    exact.length > 0
      ? exact
      : POWERSHELL_PARAMS.filter((entry) => entry.name.toLowerCase().startsWith(prefix))
  if (candidates.length === 1) {
    return { kind: candidates[0]?.kind ?? 'unknown', hasInlineValue }
  }
  return { kind: candidates.length > 1 ? 'ambiguous' : 'unknown', hasInlineValue }
}

function findPowerShellScriptIndex(argv: readonly string[]): number | null {
  let index = 1
  while (index < argv.length) {
    const token = argv[index] ?? ''
    if (!isPowerShellParamToken(token)) {
      // Positional script path (e.g. pwsh ./wrapper.ps1 or /tmp/wrapper.ps1).
      return index
    }
    const param = resolvePowerShellParam(token)
    switch (param.kind) {
      case 'file':
        // Everything after `-File <script>` belongs to the script, including -NoExit.
        return index + 1 < argv.length ? index + 1 : null
      case 'refuse':
      case 'ambiguous':
        return null
      case 'value':
        index += param.hasInlineValue ? 1 : 2
        break
      case 'flag':
      case 'unknown':
        index += 1
        break
    }
  }
  return null
}

function findPosixScriptIndex(argv: readonly string[], isFish: boolean): number | null {
  let index = 1
  while (index < argv.length) {
    const kind = classifyShellOptionToken(argv[index] ?? '', isFish)
    switch (kind) {
      case 'double-dash':
        return index + 1 < argv.length ? index + 1 : null
      case 'arg-option':
        index += 2
        break
      case 'long-option':
      case 'flag':
        index += 1
        break
      case 'c-cluster':
        return null
      case 'operand':
        return index
    }
  }
  return null
}

function deriveShellScriptOperand(command: string, commandArgs: readonly string[]): string | null {
  if (!isShellProcess(command)) {
    return null
  }
  const argv = [command, ...commandArgs]
  const index = isPowerShellProcess(command)
    ? findPowerShellScriptIndex(argv)
    : findPosixScriptIndex(argv, isFishProcessName(command))
  const value = index !== null && index >= 1 ? commandArgs[index - 1] : undefined
  return value && value.trim() ? value : null
}

function scriptOperandMatchesCommand(operand: string, command: string): boolean {
  if (!command) {
    return false
  }
  for (const form of [command, `'${command}'`, `"${command}"`]) {
    if (operand.startsWith(form)) {
      const after = operand.slice(form.length)
      if (after === '' || /^\s/.test(after)) {
        return true
      }
    }
  }
  if (command.includes('/') || command.includes('\\')) {
    return false
  }
  let from = 0
  for (;;) {
    const found = operand.indexOf(`/${command}`, from)
    if (found === -1) {
      return false
    }
    const before = operand.slice(0, found)
    const after = operand.slice(found + command.length + 1)
    if (!/[\s'"]/.test(before) && (after === '' || /^\s/.test(after))) {
      return true
    }
    from = found + 1
  }
}

function isOptionFlagToken(token: string): boolean {
  return token.startsWith('-') || token.startsWith('+')
}

function posixPrefixValidBeforeOperand(tokens: readonly string[], isFish: boolean): boolean {
  let index = 0
  while (index < tokens.length) {
    const kind = classifyShellOptionToken(tokens[index] ?? '', isFish)
    switch (kind) {
      case 'c-cluster':
        return false
      case 'double-dash':
        // '--' must sit immediately before the script operand at end of prefix.
        return index === tokens.length - 1
      case 'arg-option': {
        let next = index + 1
        while (next < tokens.length && !isOptionFlagToken(tokens[next] ?? '')) {
          next += 1
        }
        // Option values may span spaces (several non-option tokens), but must be non-empty.
        if (next === index + 1) {
          return false
        }
        index = next
        break
      }
      case 'flag':
      case 'long-option':
        index += 1
        break
      case 'operand':
        return false
    }
  }
  return true
}

function powershellPrefixValidBeforeOperand(tokens: readonly string[]): boolean {
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index] ?? ''
    if (!isPowerShellParamToken(token)) {
      return false
    }
    const param = resolvePowerShellParam(token)
    switch (param.kind) {
      case 'file':
        // Script operand follows -File immediately; tokens after it belong to the script.
        return index === tokens.length - 1
      case 'refuse':
      case 'ambiguous':
        return false
      case 'value': {
        if (param.hasInlineValue) {
          index += 1
          break
        }
        let next = index + 1
        while (next < tokens.length && !isPowerShellParamToken(tokens[next] ?? '')) {
          next += 1
        }
        if (next === index + 1) {
          return false
        }
        index = next
        break
      }
      case 'flag':
      case 'unknown':
        index += 1
        break
    }
  }
  return true
}

export function isShellScriptWrapperCommandLine(line: string, expectedScript: string): boolean {
  if (!expectedScript) {
    return false
  }
  const headMatch = /^\s*(\S+)/.exec(line)
  const interp = headMatch?.[1] ?? ''
  if (!interp || !isShellProcess(interp)) {
    return false
  }
  const bodyStart = (headMatch?.index ?? 0) + interp.length
  const body = line.slice(bodyStart)
  const isPs = isPowerShellProcess(interp)
  const isFish = isFishProcessName(interp)

  // ps command strings flatten argv whitespace: test each token-start candidate against full script match + valid option prefix.
  for (const match of body.matchAll(/\S+/g)) {
    const start = match.index ?? 0
    if (!scriptOperandMatchesCommand(body.slice(start), expectedScript)) {
      continue
    }
    const prefixTokens: string[] = []
    for (const m of body.slice(0, start).matchAll(/\S+/g)) {
      prefixTokens.push(m[0])
    }
    const prefixOk = isPs
      ? powershellPrefixValidBeforeOperand(prefixTokens)
      : posixPrefixValidBeforeOperand(prefixTokens, isFish)
    if (prefixOk) {
      return true
    }
  }
  return false
}

export function decideCustomCliForegroundCommand(input: {
  shellInFrontByPaint: boolean
  attributedPaint: boolean
  foreground: string | null
  shellConfirmedForeground: boolean | null
  expectedScript?: string
  foregroundCommandLines?: readonly string[]
}): boolean {
  if (input.shellInFrontByPaint) {
    return false
  }
  if (input.attributedPaint) {
    return true
  }
  if (!input.foreground || input.shellConfirmedForeground === true) {
    return false
  }
  if (!isShellProcess(input.foreground)) {
    return true
  }
  // Shell-named foreground (e.g. script wrapper): require argv proof that it is running this preset's script, not sitting at an interactive shell prompt.
  const expectedScript = input.expectedScript
  if (!expectedScript || !input.foregroundCommandLines) {
    return false
  }
  return input.foregroundCommandLines.some((line) =>
    isShellScriptWrapperCommandLine(line, expectedScript)
  )
}

export async function readCustomCliPromptForegroundEvidence(
  ptyId: string,
  flags: ForegroundFlags,
  controller: Pick<RuntimePtyController, 'confirmShellForeground' | 'inspectProcess'> | null,
  getForegroundProcess: (ptyId: string) => Promise<string | null>,
  expectedScript: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (flags.shellInFrontByPaint || flags.attributedPaint) {
    return decideCustomCliForegroundCommand({
      ...flags,
      foreground: null,
      shellConfirmedForeground: null
    })
  }
  const foreground = await getForegroundProcess(ptyId).catch(() => null)
  if (!foreground || signal?.aborted) {
    return false
  }
  if (isShellProcess(foreground)) {
    const inspection = controller?.inspectProcess
      ? await controller
          .inspectProcess(ptyId, { includeForegroundCommandLines: true })
          .catch(() => null)
      : null
    if (signal?.aborted) {
      return false
    }
    const foregroundCommandLines =
      inspection && 'foregroundCommandLines' in inspection
        ? inspection.foregroundCommandLines
        : undefined
    return decideCustomCliForegroundCommand({
      ...flags,
      foreground,
      shellConfirmedForeground: null,
      expectedScript,
      ...(foregroundCommandLines !== undefined ? { foregroundCommandLines } : {})
    })
  }
  const shellConfirmedForeground = controller?.confirmShellForeground
    ? await controller.confirmShellForeground(ptyId).catch(() => null)
    : null
  if (signal?.aborted) {
    return false
  }
  return decideCustomCliForegroundCommand({
    ...flags,
    foreground,
    shellConfirmedForeground
  })
}

export async function withDeadlineBudget<T>(
  work: () => Promise<T>,
  remainingMs: number,
  fallback: T
): Promise<T> {
  if (remainingMs <= 0) {
    return fallback
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work().catch(() => fallback),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), remainingMs)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

export async function resolveCustomCliPromptScriptTarget(
  input: {
    command: string
    commandArgs: readonly string[]
    envHome?: string
    isRemoteScope: boolean
    localHome: string
    remainingBudgetMs: number
  },
  lookupRemoteHome: (budgetMs: number) => Promise<string | null>
): Promise<string | null> {
  const rawTarget = isShellProcess(input.command)
    ? deriveShellScriptOperand(input.command, input.commandArgs)
    : input.command
  if (rawTarget === null || !rawTarget.trim()) {
    return null
  }
  if (!rawTarget.startsWith('~/')) {
    return rawTarget
  }
  if (input.envHome) {
    return expandHomePrefix(rawTarget, input.envHome)
  }
  if (!input.isRemoteScope) {
    return expandHomePrefix(rawTarget, input.localHome)
  }
  const remoteHome = await withDeadlineBudget(
    () => lookupRemoteHome(input.remainingBudgetMs).catch(() => null),
    input.remainingBudgetMs,
    null
  )
  return remoteHome ? expandHomePrefix(rawTarget, remoteHome) : null
}

/** Synchronously re-check cancellation and handle binding at the write boundary so no await separates them. */
export function writeCustomCliPromptOnHost(
  host: {
    getPtyId: (handle: string) => string | null
    write: (ptyId: string, data: string, inputKind: 'launch') => boolean | void
  },
  handle: string,
  readyPtyId: string,
  content: string,
  signal: AbortSignal | undefined,
  isShellInFrontNow: () => boolean,
  isGenerationCurrent: () => boolean
): boolean {
  if (
    signal?.aborted ||
    isShellInFrontNow() ||
    !isGenerationCurrent() ||
    host.getPtyId(handle) !== readyPtyId
  ) {
    return false
  }
  return host.write(readyPtyId, `${wrapTerminalBracketedPasteText(content)}\r`, 'launch') === true
}
