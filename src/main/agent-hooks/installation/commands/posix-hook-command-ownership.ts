import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import {
  isExactUnmarkedCodexPosixWrapper,
  isOrcaPosixCondition,
  unquoteSinglePosixToken
} from './posix-condition-clauses'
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
  type ManagedHookEnvPair,
  type ManagedPathOwnershipContext
} from './windows-hook-command-ownership'

const CODEX_FORM_MARKER_PREFIX = /^:\s+orca-agent-hook-form=\d+;\s*/
const ALIAS_PANE_GUARD_CLAUSE = '[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ]'
const CODEX_SILENT_PANE_EXIT_PREFIX = `${buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias: false })}; `
const ALIAS_SILENT_PANE_EXIT_PREFIX = `${buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias: true })}; `
const ALIAS_REPLY_PANE_EXIT_PREFIXES = MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS.map((reply) => ({
  prefix: `${buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias: true, fallbackStdout: reply })}; `,
  reply
}))
const printfPrefix = (reply: string, isHistorical: boolean) => ({
  prefix: `printf '%s\\n' ${quotePosixShell(reply)};`,
  reply,
  isHistorical
})
const POSIX_FALLBACK_PRINTF_PREFIXES = [
  ...MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS.map((reply) => printfPrefix(reply, false)),
  ...HISTORICAL_FALLBACK_STDOUT_LITERALS.map((reply) => printfPrefix(reply, true)),
  { prefix: "printf '{}\\n';", reply: '{}', isHistorical: false }
] as const

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const RUNTIME_HOME_WINDOWS_BRANCH_PATTERN = new RegExp(
  `^if\\s+(?:\\[\\s+-n\\s+"\\$\\{ORCA_PANE_KEY-\\}\\$\\{ORCA_AGENT_PANE-\\}"\\s+\\]\\s+&&\\s+)?\\[\\s+-f\\s+("\\$\\{HOME-\\}/\\.orca/agent-hooks/[^"]+")\\s+\\];\\s+then\\s+case\\s+"\\$\\{HOME-\\}"\\s+in\\s+${escapeRegExp(WINDOWS_GIT_BASH_RUNTIME_HOME_UNSAFE)}\\)\\s+if\\s+\\[\\s+-f\\s+"\\$\\{SYSTEMROOT-\\}/System32/WindowsPowerShell/v1\\.0/powershell\\.exe"\\s+\\];\\s+then\\s+([\\s\\S]+?);\\s+else\\s+([\\s\\S]+?);\\s+fi\\s+;;\\s+\\*\\)\\s+("\\$\\{HOME-\\}/\\.orca/agent-hooks/[^"]+")\\s+;;\\s+esac;\\s+else\\s+([\\s\\S]+?);\\s+fi$`
)
const RUNTIME_HOME_WRAPPER_PATTERN =
  /^if\s+\[\s+-z\s+"\$\{HOME-\}"\s+\];\s+then\s+([\s\S]+?);\s+else\s+case\s+"\$\{OSTYPE-\}"\s+in\s+msys\*\|cygwin\*\|win32\*\)\s+([\s\S]+?)\s+;;\s+\*\)\s+(if\s+[\s\S]+?)\s+;;\s+esac;\s+fi$/
const RUNTIME_HOME_FALLBACK_PATTERN =
  /^case\s+"\$\{OSTYPE-\}"\s+in\s+msys\*\|cygwin\*\|win32\*\)\s+([\s\S]+?)\s+;;\s+\*\)\s+([\s\S]+?)\s+;;\s+esac$/

type ParsedPosixFallback = {
  reply: string | undefined
  isHistorical: boolean
  isNoDrainExit: boolean
}
export type PosixCommandParsers = {
  isManagedScriptPath: (rawPath: string, scriptNames: ReadonlySet<string>) => boolean
  parseDirectShell: (
    command: string,
    ctx: ManagedPathOwnershipContext,
    options?: { runtimeHome?: boolean }
  ) => { env: ManagedHookEnvPair | null } | null
}

function parseOrcaPosixFallback(fallback: string): ParsedPosixFallback | null {
  let rest = fallback.trim()
  let reply: string | undefined
  let isHistorical = false
  const pf = POSIX_FALLBACK_PRINTF_PREFIXES.find((e) => rest.startsWith(e.prefix))
  if (pf) {
    ;({ reply, isHistorical } = pf)
    rest = rest.slice(pf.prefix.length).trimStart()
  }
  if (rest.startsWith(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD)) {
    rest = rest
      .slice(WINDOWS_GIT_BASH_HOOK_ENVIRONMENT_GUARD.length)
      .trimStart()
      .replace(/^;\s*/, '')
  }
  if (rest.endsWith("; printf '{}\\n'")) {
    if (reply !== undefined) {
      return null
    }
    reply = '{}'
    rest = rest.slice(0, -"; printf '{}\\n'".length).trimEnd()
  }
  if (rest === POSIX_HOOK_NEUTRAL_JSON_EXEC_DRAIN_COMMAND) {
    return reply === undefined ? { reply: '{}', isHistorical: false, isNoDrainExit: false } : null
  }
  if (rest === 'exit 0') {
    return reply !== undefined && !isHistorical
      ? { reply, isHistorical: false, isNoDrainExit: true }
      : null
  }
  const validTail =
    rest === '' ||
    rest === ':' ||
    rest === POSIX_HOOK_STDIN_DRAIN_COMMAND ||
    rest === POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND ||
    /^cat[ \t]+>\/dev\/null[ \t]+2>&1[ \t]*\|\|[ \t]*:$/.test(rest)
  return validTail ? { reply, isHistorical, isNoDrainExit: false } : null
}

function sameRuntimeHomeFallbacks(
  a: ParsedPosixFallback | null,
  b: ParsedPosixFallback | null
): ParsedPosixFallback | null {
  return a &&
    b &&
    !a.isHistorical &&
    !b.isHistorical &&
    a.reply === b.reply &&
    a.isNoDrainExit === b.isNoDrainExit
    ? a
    : null
}

function parseOrcaRuntimeHomeWindowsBranch(
  branch: string,
  ctx: ManagedPathOwnershipContext,
  parsers: PosixCommandParsers
) {
  const outer = branch.trim().match(RUNTIME_HOME_WINDOWS_BRANCH_PATTERN)
  if (!outer || outer[1] !== outer[4] || !parsers.isManagedScriptPath(outer[1], ctx.scriptNames)) {
    return null
  }
  const encodedPs = parseManagedPowerShellEncodedCommand(outer[2], ctx)
  const fb = sameRuntimeHomeFallbacks(
    parseOrcaPosixFallback(outer[3]),
    parseOrcaPosixFallback(outer[5])
  )
  return encodedPs && fb && encodedPs.reply === fb.reply ? fb : null
}

function parseManagedPosixIfWrapper(
  command: string,
  ctx: ManagedPathOwnershipContext,
  parsers: PosixCommandParsers,
  options: { runtimeHome?: boolean } = {}
) {
  const trimmed = command.trim()
  if (!trimmed.startsWith('if ') || !trimmed.endsWith('; fi')) {
    return null
  }
  let rest = trimmed.slice('if '.length, -'; fi'.length)
  let isFirst = true
  let hasManagedBranch = false
  let hasPaneGuard = false
  let env: ManagedHookEnvPair | null = null
  const allowBarePaneKey = ctx.agentName === 'codex'
  while (rest.length > 0) {
    if (!isFirst && rest.startsWith('; else ')) {
      const fallback = hasManagedBranch
        ? parseOrcaPosixFallback(rest.slice('; else '.length))
        : null
      return fallback ? { env, fallback, hasPaneGuard } : null
    }
    if (!isFirst && !rest.startsWith('; elif ')) {
      return null
    }
    rest = isFirst ? rest : rest.slice('; elif '.length)
    isFirst = false
    const thenIdx = rest.indexOf('; then ')
    if (thenIdx === -1) {
      return null
    }
    const condition = rest.slice(0, thenIdx)
    const afterThen = rest.slice(thenIdx + '; then '.length)
    const nextIdx = afterThen.search(/; (?:elif|else) /)
    const parsedBody = parsers.parseDirectShell(
      nextIdx === -1 ? afterThen : afterThen.slice(0, nextIdx),
      ctx,
      options
    )
    if (
      !isOrcaPosixCondition(condition, (p) => parsers.isManagedScriptPath(p, ctx.scriptNames), {
        allowBarePaneKey
      }) ||
      !parsedBody
    ) {
      return null
    }
    hasPaneGuard ||= condition.includes(ALIAS_PANE_GUARD_CLAUSE)
    env = parsedBody.env ?? env
    hasManagedBranch = true
    rest = nextIdx === -1 ? '' : afterThen.slice(nextIdx)
  }
  return hasManagedBranch
    ? {
        env,
        fallback: { reply: undefined, isHistorical: false, isNoDrainExit: false },
        hasPaneGuard
      }
    : null
}

function stripLeadingPosixWrapperPrefixes(command: string, ctx: ManagedPathOwnershipContext) {
  const stripOpt = (value: string, prefix: string) =>
    value.startsWith(prefix)
      ? { rest: value.slice(prefix.length), ok: true }
      : { rest: value, ok: false }
  if (CODEX_FORM_MARKER_PREFIX.test(command)) {
    const s = stripOpt(command.replace(CODEX_FORM_MARKER_PREFIX, ''), CODEX_SILENT_PANE_EXIT_PREFIX)
    return ctx.agentName === 'codex'
      ? { rest: s.rest, hasPaneExit: s.ok, paneExitReply: undefined, nonRuntimeHomeOnly: true }
      : null
  }
  if (command.startsWith(HOOK_PARENT_CAPTURE)) {
    const s = stripOpt(command.slice(HOOK_PARENT_CAPTURE.length), ALIAS_SILENT_PANE_EXIT_PREFIX)
    return { rest: s.rest, hasPaneExit: s.ok, paneExitReply: undefined, nonRuntimeHomeOnly: true }
  }
  // Historical async entries exported before the wrapper; early-exit ones export after the pane exit.
  if (command.startsWith(POSIX_HOOK_ASYNC_FLAG)) {
    return {
      rest: command.slice(POSIX_HOOK_ASYNC_FLAG.length),
      hasPaneExit: false,
      paneExitReply: undefined,
      nonRuntimeHomeOnly: false
    }
  }
  const replyEntry = ALIAS_REPLY_PANE_EXIT_PREFIXES.find((e) => command.startsWith(e.prefix))
  const silent = replyEntry ? null : stripOpt(command, ALIAS_SILENT_PANE_EXIT_PREFIX)
  const hasPaneExit = Boolean(replyEntry || silent?.ok)
  let rest = replyEntry ? command.slice(replyEntry.prefix.length) : (silent?.rest ?? command)
  if (hasPaneExit && rest.startsWith(POSIX_HOOK_ASYNC_FLAG)) {
    rest = rest.slice(POSIX_HOOK_ASYNC_FLAG.length)
  }
  return { rest, hasPaneExit, paneExitReply: replyEntry?.reply, nonRuntimeHomeOnly: false }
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
  if (ctx.agentName === 'codex' && rest.startsWith(ALIAS_SILENT_PANE_EXIT_PREFIX)) {
    return isExactUnmarkedCodexPosixWrapper(rest.slice(ALIAS_SILENT_PANE_EXIT_PREFIX.length), ctx)
  }
  const stripped = stripLeadingPosixWrapperPrefixes(rest, ctx)
  if (!stripped) {
    return false
  }
  const rt = stripped.rest.match(RUNTIME_HOME_WRAPPER_PATTERN)
  if (rt) {
    const homeMatch = stripped.nonRuntimeHomeOnly
      ? null
      : rt[1].trim().match(RUNTIME_HOME_FALLBACK_PATTERN)
    const homeFb = homeMatch
      ? sameRuntimeHomeFallbacks(
          parseOrcaPosixFallback(homeMatch[1]),
          parseOrcaPosixFallback(homeMatch[2])
        )
      : null
    const winFb = parseOrcaRuntimeHomeWindowsBranch(rt[2], ctx, parsers)
    const posixBranch = parseManagedPosixIfWrapper(rt[3], ctx, parsers, { runtimeHome: true })
    const fb = sameRuntimeHomeFallbacks(
      sameRuntimeHomeFallbacks(homeFb, winFb),
      posixBranch?.fallback ?? null
    )
    return (
      fb !== null &&
      posixBranch !== null &&
      (!stripped.hasPaneExit || (stripped.paneExitReply === fb.reply && !fb.isNoDrainExit)) &&
      (!fb.isNoDrainExit || posixBranch.hasPaneGuard) &&
      isAllowedManagedHookReply(fb.reply, ctx, { allowHistorical: false, runtimeHome: true })
    )
  }
  const parsedIf = parseManagedPosixIfWrapper(stripped.rest, ctx, parsers)
  if (!parsedIf) {
    return false
  }
  const { fallback, env, hasPaneGuard } = parsedIf
  const strictShape = stripped.hasPaneExit || fallback.isNoDrainExit
  const shapeOk = stripped.hasPaneExit
    ? !fallback.isNoDrainExit && fallback.reply === stripped.paneExitReply
    : !fallback.isNoDrainExit || hasPaneGuard
  return (
    shapeOk &&
    (!strictShape || !fallback.isHistorical) &&
    isAllowedManagedHookReply(fallback.reply, ctx, {
      allowHistorical: !strictShape,
      env,
      requireReply: strictShape || hasPaneGuard
    })
  )
}
