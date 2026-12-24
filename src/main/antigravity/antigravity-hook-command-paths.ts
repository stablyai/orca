import path from 'node:path'
import { quotePowerShellLiteral } from '../../shared/shell/launch/powershell-native-argument'
import {
  quoteCmdDoubleQuoted,
  quotePosixShell
} from '../../shared/shell/launch/shell-argument-quoting'
import {
  applyReplacements,
  detectShellKindForExecutable,
  hasShellExpansion,
  isControlKeyword,
  isInlineCodeFlag,
  isRelativeHookCommandPath,
  isScriptInterpreter,
  isShellCommandFlag,
  pushPathReplacement,
  type TextReplacement
} from './antigravity-hook-shell-syntax'
import {
  decodePosixDoubleQuoted,
  tokenizeShellCommand,
  type HookShellKind,
  type ShellToken
} from './antigravity-hook-shell-tokenizer'

export type { HookShellKind } from './antigravity-hook-shell-tokenizer'
export {
  detectShellKindForExecutable,
  isRelativeHookCommandPath
} from './antigravity-hook-shell-syntax'

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

function rewritePosixDoubleQuotedInner(
  rawInner: string,
  userConfigDir: string,
  platform: NodeJS.Platform
): { value: string; changed: boolean } {
  const decoded = decodePosixDoubleQuoted(rawInner)
  const reps = collectShellCommandReplacements(decoded.value, userConfigDir, 'posix', platform)
  if (reps.length === 0) {
    return { value: rawInner, changed: false }
  }
  const mapped = reps.map((rep) => ({
    start: decoded.charStarts[rep.start]!,
    end: decoded.charEnds[rep.end - 1]!,
    text: rep.text.replace(/["$`\\]/g, '\\$&')
  }))
  return { value: applyReplacements(rawInner, mapped), changed: true }
}

function rewriteNestedShellToken(
  command: string,
  token: ShellToken,
  parentShell: HookShellKind,
  targetShell: HookShellKind,
  userConfigDir: string,
  platform: NodeJS.Platform
): TextReplacement | null {
  if (
    parentShell === 'posix' &&
    targetShell === 'posix' &&
    token.quote === 'double' &&
    token.innerStart !== undefined &&
    token.innerEnd !== undefined
  ) {
    const rewritten = rewritePosixDoubleQuotedInner(
      command.slice(token.innerStart, token.innerEnd),
      userConfigDir,
      platform
    )
    return rewritten.changed
      ? { start: token.start, end: token.end, text: `"${rewritten.value}"` }
      : null
  }
  const innerReplacements = collectShellCommandReplacements(
    token.value,
    userConfigDir,
    targetShell,
    platform,
    parentShell
  )
  if (innerReplacements.length === 0) {
    return null
  }
  const innerValue = applyReplacements(token.value, innerReplacements)
  if (parentShell === 'posix') {
    return { start: token.start, end: token.end, text: quotePosixShell(innerValue) }
  }
  if (parentShell === 'powershell') {
    return { start: token.start, end: token.end, text: quotePowerShellLiteral(innerValue) }
  }
  // Keep cmd.exe quote parity for PowerShell payloads; cmd.exe /c strips only the outermost quotes.
  const text = targetShell === 'powershell' ? quoteCmdDoubleQuoted(innerValue) : `"${innerValue}"`
  return { start: token.start, end: token.end, text }
}

function collectShellCommandReplacements(
  command: string,
  userConfigDir: string,
  shellKind: HookShellKind,
  platform: NodeJS.Platform,
  parentShell?: HookShellKind
): TextReplacement[] {
  const tokens = tokenizeShellCommand(command, shellKind)
  const replacements: TextReplacement[] = []
  let atCommandStart = true
  let hasPowerShellCallOp = false
  let activeShell: HookShellKind | null = null
  let activeExecutable: string | undefined
  let expectingScript = false
  let inCmdIf = false
  let expectingCmdExistPath = false
  let previousArg: string | null = null

  const resetCommand = (callOp: boolean): void => {
    hasPowerShellCallOp = callOp
    atCommandStart = true
    activeShell = null
    activeExecutable = undefined
    expectingScript = false
    inCmdIf = false
    expectingCmdExistPath = false
    previousArg = null
  }

  for (const token of tokens) {
    if (token.isOperator) {
      if (token.isPowerShellCallOp) {
        resetCommand(true)
      } else if (token.resetsCommand) {
        resetCommand(false)
      }
      continue
    }
    if (atCommandStart) {
      if (shellKind === 'posix' && ENV_ASSIGNMENT.test(token.value)) {
        continue
      }
      if (shellKind === 'powershell' && token.value === '.' && token.quote === 'none') {
        hasPowerShellCallOp = true
        continue
      }
      if (token.quote === 'none' && isControlKeyword(token.value, shellKind)) {
        continue
      }
      const needsCallOp = shellKind === 'powershell' && !hasPowerShellCallOp
      atCommandStart = false
      hasPowerShellCallOp = false
      activeShell = detectShellKindForExecutable(token.value)
      activeExecutable = token.value
      expectingScript = isScriptInterpreter(token.value)
      inCmdIf =
        shellKind === 'windows' && token.quote === 'none' && token.value.toLowerCase() === 'if'
      expectingCmdExistPath = false
      previousArg = token.value
      pushPathReplacement(
        replacements,
        token,
        userConfigDir,
        shellKind,
        platform,
        needsCallOp,
        parentShell
      )
      continue
    }
    const prevLower = previousArg?.toLowerCase() ?? ''
    if (
      activeShell !== null &&
      previousArg !== null &&
      isShellCommandFlag(previousArg, activeShell)
    ) {
      const replacement = rewriteNestedShellToken(
        command,
        token,
        shellKind,
        activeShell,
        userConfigDir,
        platform
      )
      if (replacement) {
        replacements.push(replacement)
      }
      expectingScript = false
    } else if (
      expectingCmdExistPath ||
      (activeShell === 'powershell' && (prevLower === '-file' || prevLower === '-f'))
    ) {
      expectingCmdExistPath = false
      pushPathReplacement(
        replacements,
        token,
        userConfigDir,
        shellKind,
        platform,
        false,
        parentShell
      )
    } else if (inCmdIf) {
      const lower = token.value.toLowerCase()
      if (lower === 'exist') {
        expectingCmdExistPath = true
        inCmdIf = false
      } else if (lower !== 'not') {
        inCmdIf = false
      }
    } else if (expectingScript && isInlineCodeFlag(activeExecutable, token.value)) {
      expectingScript = false
    } else if (expectingScript && !token.value.startsWith('-')) {
      expectingScript = false
      pushPathReplacement(
        replacements,
        token,
        userConfigDir,
        shellKind,
        platform,
        false,
        parentShell
      )
    }
    previousArg = token.value
  }

  return replacements
}

export function rewriteShellCommandRelativePaths(
  command: string,
  userConfigDir: string,
  shellKind: HookShellKind,
  platform: NodeJS.Platform
): { value: string; changed: boolean } {
  const replacements = collectShellCommandReplacements(command, userConfigDir, shellKind, platform)
  if (replacements.length === 0) {
    return { value: command, changed: false }
  }
  return { value: applyReplacements(command, replacements), changed: true }
}

export function rewriteExecArgsRelativePaths(
  args: readonly unknown[],
  userConfigDir: string,
  platform: NodeJS.Platform,
  commandExecutable?: string
): { value: unknown[]; changed: boolean } {
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const activeShell = commandExecutable ? detectShellKindForExecutable(commandExecutable) : null
  let expectingScript = commandExecutable ? isScriptInterpreter(commandExecutable) : false
  let changed = false
  let previous: string | null = null
  const next = args.map((item) => {
    if (typeof item !== 'string') {
      previous = null
      return item
    }
    const prev = previous
    const prevLower = prev?.toLowerCase() ?? ''
    previous = item
    if (activeShell !== null && prev !== null && isShellCommandFlag(prev, activeShell)) {
      expectingScript = false
      if (
        activeShell === 'windows' &&
        !/[\s&|;()<>^]/.test(item) &&
        isRelativeHookCommandPath(item, platform) &&
        !hasShellExpansion(item, activeShell)
      ) {
        changed = true
        return pathApi.resolve(userConfigDir, item)
      }
      const rewritten = rewriteShellCommandRelativePaths(item, userConfigDir, activeShell, platform)
      if (rewritten.changed) {
        changed = true
        return rewritten.value
      }
      return item
    }
    if (activeShell === 'powershell' && (prevLower === '-file' || prevLower === '-f')) {
      if (isRelativeHookCommandPath(item, platform) && !hasShellExpansion(item, activeShell)) {
        changed = true
        return pathApi.resolve(userConfigDir, item)
      }
      return item
    }
    if (expectingScript && isInlineCodeFlag(commandExecutable, item)) {
      expectingScript = false
      return item
    }
    if (expectingScript && !item.startsWith('-')) {
      expectingScript = false
      if (isRelativeHookCommandPath(item, platform)) {
        changed = true
        return pathApi.resolve(userConfigDir, item)
      }
    }
    return item
  })
  return { value: next, changed }
}
