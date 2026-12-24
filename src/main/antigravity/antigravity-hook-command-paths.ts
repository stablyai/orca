import path from 'node:path'
import { quotePowerShellLiteral } from '../../shared/shell/launch/powershell-native-argument'
import {
  quoteCmdDoubleQuoted,
  quotePosixShell
} from '../../shared/shell/launch/shell-argument-quoting'
import { createInterpreterArgState, stepInterpreterArg } from './antigravity-hook-interpreters'
import {
  advanceCmdIfStage,
  applyReplacements,
  decodePowerShellDoubleQuoted,
  detectShellKindForExecutable,
  hasActiveParentInterpolation,
  hasShellExpansion,
  isControlKeyword,
  isRelativeHookCommandPath,
  isShellCommandFlag,
  pushPathReplacement,
  type CmdIfStage,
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

function rewriteDoubleQuotedInner(
  rawInner: string,
  userConfigDir: string,
  parentShell: 'posix' | 'powershell',
  targetShell: HookShellKind,
  platform: NodeJS.Platform
): { value: string; changed: boolean } {
  const decoded =
    parentShell === 'posix'
      ? decodePosixDoubleQuoted(rawInner)
      : decodePowerShellDoubleQuoted(rawInner)
  const reps = collectShellCommandReplacements(
    decoded.value,
    userConfigDir,
    targetShell,
    platform,
    parentShell
  )
  if (reps.length === 0) {
    return { value: rawInner, changed: false }
  }
  const escape = (text: string) =>
    parentShell === 'posix' ? text.replace(/["$`\\]/g, '\\$&') : text.replace(/[`"$]/g, '`$&')
  const mapped = reps.map((rep) => ({
    start: decoded.charStarts[rep.start]!,
    end: decoded.charEnds[rep.end - 1]!,
    text: escape(rep.text)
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
    (parentShell === 'posix' || parentShell === 'powershell') &&
    token.quote === 'double' &&
    token.innerStart !== undefined &&
    token.innerEnd !== undefined
  ) {
    const rewritten = rewriteDoubleQuotedInner(
      command.slice(token.innerStart, token.innerEnd),
      userConfigDir,
      parentShell,
      targetShell,
      platform
    )
    return rewritten.changed
      ? { start: token.start, end: token.end, text: `"${rewritten.value}"` }
      : null
  }
  if (
    (parentShell === 'posix' || parentShell === 'powershell') &&
    token.quote === 'none' &&
    hasActiveParentInterpolation(command.slice(token.start, token.end), parentShell)
  ) {
    return null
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
  let interpreterState = createInterpreterArgState(undefined)
  let cmdIfStage: CmdIfStage = null
  let previousArg: string | null = null

  const resetCommand = (callOp: boolean): void => {
    hasPowerShellCallOp = callOp
    atCommandStart = true
    activeShell = null
    interpreterState = createInterpreterArgState(undefined)
    cmdIfStage = null
    previousArg = null
  }
  const pushPath = (token: ShellToken, needsCallOp = false): void =>
    pushPathReplacement(
      replacements,
      token,
      userConfigDir,
      shellKind,
      platform,
      needsCallOp,
      parentShell
    )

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
      interpreterState = createInterpreterArgState(token.value)
      cmdIfStage =
        shellKind === 'windows' && token.quote === 'none' && token.value.toLowerCase() === 'if'
          ? 'head'
          : null
      previousArg = token.value
      pushPath(token, needsCallOp)
      continue
    }
    const prevLower = previousArg?.toLowerCase() ?? ''
    if (cmdIfStage === 'exist-path') {
      pushPath(token)
      resetCommand(false)
      continue
    }
    if (cmdIfStage === 'skip-one') {
      resetCommand(false)
      continue
    }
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
      interpreterState.expectingScript = false
    } else if (activeShell === 'powershell' && (prevLower === '-file' || prevLower === '-f')) {
      pushPath(token)
    } else if (cmdIfStage === 'head' || cmdIfStage === 'cmp-op') {
      const step = advanceCmdIfStage(cmdIfStage, token, command.slice(token.start, token.end))
      if (step.resetCommand) {
        resetCommand(false)
        continue
      }
      cmdIfStage = step.next
    } else if (stepInterpreterArg(interpreterState, token.value) === 'consume-script') {
      pushPath(token)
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
  const interpreterState = createInterpreterArgState(commandExecutable)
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
      interpreterState.expectingScript = false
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
    if (
      stepInterpreterArg(interpreterState, item) === 'consume-script' &&
      isRelativeHookCommandPath(item, platform)
    ) {
      changed = true
      return pathApi.resolve(userConfigDir, item)
    }
    return item
  })
  return { value: next, changed }
}
