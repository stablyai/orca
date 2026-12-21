import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { isOrcaPosixCondition, unquoteSinglePosixToken } from './posix-condition-clauses'
import { POSIX_HOOK_ASYNC_FLAG } from './posix-hook-command'
import { WINDOWS_GIT_BASH_RUNTIME_HOME_UNSAFE } from './runtime-home-hook-command'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import {
  buildPosixPaneEarlyExitCommand,
  MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS,
  POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND,
  WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD
} from '../scripts/hook-stdin-contract'
import {
  HISTORICAL_FALLBACK_STDOUT_LITERALS,
  isAllowedManagedHookReply,
  parseManagedPowerShellEncodedCommand,
  type ManagedPathOwnershipContext
} from './windows-hook-command-ownership'

const CODEX_FORM_MARKER_PREFIX = /^:\s+orca-agent-hook-form=\d+;\s*/
const CODEX_SILENT_PANE_EXIT_PREFIX = `${buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias: false })}; `
const ALIAS_SILENT_PANE_EXIT_PREFIX = `${buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias: true })}; `
const ALIAS_REPLY_PANE_EXIT_PREFIXES: readonly { prefix: string; reply: string }[] =
  MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS.map((reply) => ({
    prefix: `${buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias: true, fallbackStdout: reply })}; `,
    reply
  }))
const POSIX_FALLBACK_PRINTF_PREFIXES = [
  ...MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS.map((reply) => ({
    prefix: `printf '%s\\n' ${quotePosixShell(reply)};`,
    reply,
    isHistorical: false
  })),
  ...HISTORICAL_FALLBACK_STDOUT_LITERALS.map((reply) => ({
    prefix: `printf '%s\\n' ${quotePosixShell(reply)};`,
    reply,
    isHistorical: true
  })),
  { prefix: "printf '{}\\n';", reply: '{}', isHistorical: false }
] as const

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const RUNTIME_HOME_WINDOWS_BRANCH_PATTERN = new RegExp(
  `^if\\s+(?:\\[\\s+-n\\s+"\\$\\{ORCA_PANE_KEY-\\}\\$\\{ORCA_AGENT_PANE-\\}"\\s+\\]\\s+&&\\s+)?\\[\\s+-f\\s+("\\$\\{HOME-\\}/\\.orca/agent-hooks/[^"]+")\\s+\\];\\s+then\\s+case\\s+"\\$\\{HOME-\\}"\\s+in\\s+${escapeRegExp(WINDOWS_GIT_BASH_RUNTIME_HOME_UNSAFE)}\\)\\s+if\\s+\\[\\s+-f\\s+"\\$\\{SYSTEMROOT-\\}/System32/WindowsPowerShell/v1\\.0/powershell\\.exe"\\s+\\];\\s+then\\s+([\\s\\S]+?);\\s+else\\s+([\\s\\S]+?);\\s+fi\\s+;;\\s+\\*\\)\\s+("\\$\\{HOME-\\}/\\.orca/agent-hooks/[^"]+")\\s+;;\\s+esac;\\s+else\\s+([\\s\\S]+?);\\s+fi$`
)

type ParsedPosixFallback = { reply: string | undefined; isHistorical: boolean }
export type PosixCommandParsers = {
  isManagedScriptPath: (rawPath: string, scriptNames: ReadonlySet<string>) => boolean
  parseDirectShell: (
    command: string,
    scriptNames: ReadonlySet<string>
  ) => { env: Record<string, string> } | null
}

function parseOrcaPosixFallback(fallback: string): ParsedPosixFallback | null {
  let rest = fallback.trim()
  let reply: string | undefined
  let isHistorical = false
  for (const entry of POSIX_FALLBACK_PRINTF_PREFIXES) {
    if (rest.startsWith(entry.prefix)) {
      reply = entry.reply
      isHistorical = entry.isHistorical
      rest = rest.slice(entry.prefix.length).trimStart()
      break
    }
  }
  if (rest.startsWith(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD)) {
    rest = rest.slice(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD.length).trimStart()
    if (rest.startsWith(';')) {
      rest = rest.slice(1).trimStart()
    }
  }
  if (rest.endsWith("; printf '{}\\n'")) {
    if (reply !== undefined) {
      return null
    }
    reply = '{}'
    rest = rest.slice(0, -"; printf '{}\\n'".length).trimEnd()
  }
  if (rest === POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND) {
    return reply === undefined ? { reply: '{}', isHistorical: false } : null
  }
  const validTail =
    rest === '' ||
    rest === ':' ||
    rest === 'exit 0' ||
    rest === POSIX_HOOK_STDIN_DRAIN_COMMAND ||
    rest === POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND ||
    /^cat[ \t]+>\/dev\/null[ \t]+2>&1[ \t]*\|\|[ \t]*:$/.test(rest)
  return validTail ? { reply, isHistorical } : null
}

function parseOrcaRuntimeHomeFallback(fallback: string): { reply: string | undefined } | null {
  const match = fallback
    .trim()
    .match(
      /^case\s+"\$\{OSTYPE-\}"\s+in\s+msys\*\|cygwin\*\|win32\*\)\s+([\s\S]+?)\s+;;\s+\*\)\s+([\s\S]+?)\s+;;\s+esac$/
    )
  if (!match) {
    return null
  }
  const win = parseOrcaPosixFallback(match[1])
  const posix = parseOrcaPosixFallback(match[2])
  return win && posix && !win.isHistorical && !posix.isHistorical && win.reply === posix.reply
    ? { reply: win.reply }
    : null
}

function parseOrcaRuntimeHomeWindowsBranch(
  branch: string,
  ctx: ManagedPathOwnershipContext,
  parsers: PosixCommandParsers
): { reply: string | undefined } | null {
  const outer = branch.trim().match(RUNTIME_HOME_WINDOWS_BRANCH_PATTERN)
  if (!outer || outer[1] !== outer[4] || !parsers.isManagedScriptPath(outer[1], ctx.scriptNames)) {
    return null
  }
  const encodedPs = parseManagedPowerShellEncodedCommand(outer[2], ctx)
  const psFallback = parseOrcaPosixFallback(outer[3])
  const missingFallback = parseOrcaPosixFallback(outer[5])
  if (
    !encodedPs ||
    !psFallback ||
    !missingFallback ||
    psFallback.isHistorical ||
    missingFallback.isHistorical ||
    encodedPs.reply !== psFallback.reply ||
    psFallback.reply !== missingFallback.reply
  ) {
    return null
  }
  return { reply: missingFallback.reply }
}

function parseManagedPosixIfWrapper(
  command: string,
  scriptNames: ReadonlySet<string>,
  parsers: PosixCommandParsers
): { env: Record<string, string>; fallback: ParsedPosixFallback } | null {
  const trimmed = command.trim()
  if (!trimmed.startsWith('if ') || !trimmed.endsWith('; fi')) {
    return null
  }
  let rest = trimmed.slice('if '.length, -'; fi'.length)
  let isFirst = true
  let hasManagedBranch = false
  const env: Record<string, string> = {}
  while (rest.length > 0) {
    if (!isFirst && rest.startsWith('; else ')) {
      const fallback = hasManagedBranch
        ? parseOrcaPosixFallback(rest.slice('; else '.length))
        : null
      return fallback ? { env, fallback } : null
    }
    if (!isFirst) {
      if (!rest.startsWith('; elif ')) {
        return null
      }
      rest = rest.slice('; elif '.length)
    }
    isFirst = false
    const thenIdx = rest.indexOf('; then ')
    if (thenIdx === -1) {
      return null
    }
    const condition = rest.slice(0, thenIdx)
    const afterThen = rest.slice(thenIdx + '; then '.length)
    const nextElif = afterThen.indexOf('; elif ')
    const nextElse = afterThen.indexOf('; else ')
    const nextIdx =
      nextElif !== -1 && (nextElse === -1 || nextElif < nextElse) ? nextElif : nextElse
    const body = nextIdx === -1 ? afterThen : afterThen.slice(0, nextIdx)
    const parsedBody = parsers.parseDirectShell(body, scriptNames)
    if (
      !isOrcaPosixCondition(condition, (p) => parsers.isManagedScriptPath(p, scriptNames)) ||
      !parsedBody
    ) {
      return null
    }
    Object.assign(env, parsedBody.env)
    hasManagedBranch = true
    rest = nextIdx === -1 ? '' : afterThen.slice(nextIdx)
  }
  return hasManagedBranch ? { env, fallback: { reply: undefined, isHistorical: false } } : null
}

function stripLeadingPosixWrapperPrefixes(command: string, ctx: ManagedPathOwnershipContext) {
  let rest = command
  if (CODEX_FORM_MARKER_PREFIX.test(rest)) {
    if (ctx.agentName !== 'codex') {
      return null
    }
    rest = rest.replace(CODEX_FORM_MARKER_PREFIX, '')
    const hasPaneExit = rest.startsWith(CODEX_SILENT_PANE_EXIT_PREFIX)
    if (hasPaneExit) {
      rest = rest.slice(CODEX_SILENT_PANE_EXIT_PREFIX.length)
    }
    return { rest, hasPaneExit, paneExitReply: undefined, nonRuntimeHomeOnly: true }
  }
  if (ctx.agentName === 'codex' && rest.startsWith(CODEX_SILENT_PANE_EXIT_PREFIX)) {
    return {
      rest: rest.slice(CODEX_SILENT_PANE_EXIT_PREFIX.length),
      hasPaneExit: true,
      paneExitReply: undefined,
      nonRuntimeHomeOnly: true
    }
  }
  if (rest.startsWith(HOOK_PARENT_CAPTURE)) {
    rest = rest.slice(HOOK_PARENT_CAPTURE.length)
    const hasPaneExit = rest.startsWith(ALIAS_SILENT_PANE_EXIT_PREFIX)
    if (hasPaneExit) {
      rest = rest.slice(ALIAS_SILENT_PANE_EXIT_PREFIX.length)
    }
    return { rest, hasPaneExit, paneExitReply: undefined, nonRuntimeHomeOnly: true }
  }
  // Historical async entries exported before the wrapper; current ones export after the pane exit.
  if (rest.startsWith(POSIX_HOOK_ASYNC_FLAG)) {
    return {
      rest: rest.slice(POSIX_HOOK_ASYNC_FLAG.length),
      hasPaneExit: false,
      paneExitReply: undefined,
      nonRuntimeHomeOnly: false
    }
  }
  let hasPaneExit = false
  let paneExitReply: string | undefined
  if (rest.startsWith(ALIAS_SILENT_PANE_EXIT_PREFIX)) {
    rest = rest.slice(ALIAS_SILENT_PANE_EXIT_PREFIX.length)
    hasPaneExit = true
  } else {
    for (const entry of ALIAS_REPLY_PANE_EXIT_PREFIXES) {
      if (rest.startsWith(entry.prefix)) {
        rest = rest.slice(entry.prefix.length)
        hasPaneExit = true
        paneExitReply = entry.reply
        break
      }
    }
  }
  if (hasPaneExit && rest.startsWith(POSIX_HOOK_ASYNC_FLAG)) {
    rest = rest.slice(POSIX_HOOK_ASYNC_FLAG.length)
  }
  return { rest, hasPaneExit, paneExitReply, nonRuntimeHomeOnly: false }
}

export function isManagedPosixWrapperCommand(
  command: string,
  ctx: ManagedPathOwnershipContext,
  parsers: PosixCommandParsers
): boolean {
  let rest = command.trim()
  if (rest.startsWith('/bin/sh -c ')) {
    const unwrapped = unquoteSinglePosixToken(rest.slice('/bin/sh -c '.length))
    if (!unwrapped) {
      return false
    }
    rest = unwrapped.trim()
  }
  const stripped = stripLeadingPosixWrapperPrefixes(rest, ctx)
  if (!stripped) {
    return false
  }
  const runtimeHomeMatch = stripped.rest.match(
    /^if\s+\[\s+-z\s+"\$\{HOME-\}"\s+\];\s+then\s+([\s\S]+?);\s+else\s+case\s+"\$\{OSTYPE-\}"\s+in\s+msys\*\|cygwin\*\|win32\*\)\s+([\s\S]+?)\s+;;\s+\*\)\s+(if\s+[\s\S]+?)\s+;;\s+esac;\s+fi$/
  )
  if (runtimeHomeMatch) {
    if (stripped.nonRuntimeHomeOnly) {
      return false
    }
    const homeFallback = parseOrcaRuntimeHomeFallback(runtimeHomeMatch[1])
    const windowsBranch = parseOrcaRuntimeHomeWindowsBranch(runtimeHomeMatch[2], ctx, parsers)
    const posixBranch = parseManagedPosixIfWrapper(runtimeHomeMatch[3], ctx.scriptNames, parsers)
    if (
      !homeFallback ||
      !windowsBranch ||
      !posixBranch ||
      posixBranch.fallback.isHistorical ||
      homeFallback.reply !== windowsBranch.reply ||
      homeFallback.reply !== posixBranch.fallback.reply ||
      (stripped.hasPaneExit && stripped.paneExitReply !== homeFallback.reply)
    ) {
      return false
    }
    return isAllowedManagedHookReply(homeFallback.reply, ctx, {
      allowHistorical: false,
      runtimeHome: true
    })
  }
  const parsedIf = parseManagedPosixIfWrapper(stripped.rest, ctx.scriptNames, parsers)
  if (!parsedIf) {
    return false
  }
  if (stripped.hasPaneExit) {
    return (
      !parsedIf.fallback.isHistorical &&
      parsedIf.fallback.reply === stripped.paneExitReply &&
      isAllowedManagedHookReply(stripped.paneExitReply, ctx, {
        allowHistorical: false,
        env: parsedIf.env
      })
    )
  }
  return isAllowedManagedHookReply(parsedIf.fallback.reply, ctx, {
    allowHistorical: true,
    env: parsedIf.env
  })
}
