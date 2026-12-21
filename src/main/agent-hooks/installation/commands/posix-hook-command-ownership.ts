import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { quoteStartupArg } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import {
  isExactUnmarkedCodexPosixWrapper,
  isOrcaPosixCondition,
  unquoteSinglePosixToken
} from './posix-condition-clauses'
import { POSIX_HOOK_ASYNC_FLAG } from './posix-hook-command'
import { parseOrcaRuntimeHomeCommand } from './runtime-home-hook-command'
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
  type ManagedHookEnvPair
} from './managed-hook-reply'
import {
  isManagedPowerShellEncodedCommand,
  type PowerShellOwnershipDeps
} from './windows-powershell-hook-launcher'

const CODEX_FORM_MARKER_PREFIX = /^:\s+orca-agent-hook-form=\d+;\s*/
const ALIAS_PANE_GUARD_CLAUSE = '[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ]'
const HIST_CURSOR_PERM_INV = `; then ORCA_CURSOR_HOOK_RESPONSE='{"permission":"allow"}' /bin/sh `
const HIST_CURSOR_PERM_END =
  '; else printf \'%s\\n\' \'{"permission":"allow"}\'; { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi'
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

type ParsedPosixFallback = { reply?: string; isHistorical: boolean; isNoDrainExit: boolean }
export type PosixCommandParsers = {
  isManagedScriptPath: (rawPath: string, scriptNames: ReadonlySet<string>) => boolean
  parseDirectShell: (
    command: string,
    ctx: PowerShellOwnershipDeps,
    options?: { runtimeHome?: boolean; exactRawPath?: string }
  ) => { env: ManagedHookEnvPair | null } | null
}

// Frozen 4c8a3e3f25c^ Cursor permission getPosixManagedCommand/getManagedCommand templates.
function buildHistoricalCursorPermissionCommand(scriptPath: string, wrapped: boolean): string {
  const q = quotePosixShell(scriptPath)
  const raw = `if ${ALIAS_PANE_GUARD_CLAUSE} && [ -f ${q} ] && [ -r ${q} ] && [ -x ${q} ]${HIST_CURSOR_PERM_INV}${q}${HIST_CURSOR_PERM_END}`
  return wrapped ? `/bin/sh -c ${quoteStartupArg(raw, 'posix')}` : raw
}

function isHistoricalCursorPermissionCommand(cmd: string, ctx: PowerShellOwnershipDeps): boolean {
  if (ctx.agentName !== 'cursor' || !cmd.includes('{"permission":"allow"}')) {
    return false
  }
  const wrapped = cmd.startsWith('/bin/sh -c ')
  const inner = wrapped ? unquoteSinglePosixToken(cmd.slice('/bin/sh -c '.length)) : cmd
  const before = inner?.endsWith(HIST_CURSOR_PERM_END)
    ? inner.slice(0, -HIST_CURSOR_PERM_END.length)
    : null
  const invIdx = before?.lastIndexOf(HIST_CURSOR_PERM_INV) ?? -1
  const path =
    before && invIdx !== -1
      ? unquoteSinglePosixToken(before.slice(invIdx + HIST_CURSOR_PERM_INV.length))
      : null
  return (
    path !== null &&
    ctx.isManagedScriptPathValue(path, ctx.scriptNames) &&
    cmd === buildHistoricalCursorPermissionCommand(path, wrapped)
  )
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

function sameRuntimeHomeFallbacks(a: ParsedPosixFallback | null, b: ParsedPosixFallback | null) {
  return a &&
    b &&
    !a.isHistorical &&
    !b.isHistorical &&
    a.reply === b.reply &&
    a.isNoDrainExit === b.isNoDrainExit
    ? a
    : null
}

function parseRuntimeHomeFallback(fallback: string) {
  const s = fallback.trim()
  const pre = 'case "${OSTYPE-}" in msys*|cygwin*|win32*) '
  const i = s.startsWith(pre) && s.endsWith(' ;; esac') ? s.indexOf(' ;; *) ', pre.length) : -1
  return i === -1
    ? null
    : sameRuntimeHomeFallbacks(
        parseOrcaPosixFallback(s.slice(pre.length, i)),
        parseOrcaPosixFallback(s.slice(i + 7, -8))
      )
}

function parseManagedPosixIfWrapper(
  command: string,
  ctx: PowerShellOwnershipDeps,
  parsers: PosixCommandParsers,
  options: { runtimeHome?: boolean; exactRawPath?: string } = {}
) {
  const trimmed = command.trim()
  if (!trimmed.startsWith('if ') || !trimmed.endsWith('; fi')) {
    return null
  }
  let rest = trimmed.slice('if '.length, -'; fi'.length)
  let branchCount = 0
  let hasPaneGuard = false
  let env: ManagedHookEnvPair | null = null
  const pathMatches =
    options.exactRawPath !== undefined
      ? (path: string) => path === options.exactRawPath
      : (path: string) => parsers.isManagedScriptPath(path, ctx.scriptNames)
  while (rest.length > 0) {
    if (branchCount > 0 && rest.startsWith('; else ')) {
      const fallback = parseOrcaPosixFallback(rest.slice('; else '.length))
      return fallback ? { env, fallback, hasPaneGuard } : null
    }
    if (branchCount > 0 && !rest.startsWith('; elif ')) {
      return null
    }
    rest = branchCount === 0 ? rest : rest.slice('; elif '.length)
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
    const allowBarePaneKey = ctx.agentName === 'codex'
    if (!isOrcaPosixCondition(condition, pathMatches, { allowBarePaneKey }) || !parsedBody) {
      return null
    }
    branchCount += 1
    hasPaneGuard ||= condition.includes(ALIAS_PANE_GUARD_CLAUSE)
    env = parsedBody.env ?? env
    rest = nextIdx === -1 ? '' : afterThen.slice(nextIdx)
  }
  const emptyFallback = { reply: undefined, isHistorical: false, isNoDrainExit: false }
  return branchCount > 0 ? { env, fallback: emptyFallback, hasPaneGuard } : null
}

function stripLeadingPosixWrapperPrefixes(command: string, ctx: PowerShellOwnershipDeps) {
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
    const rest = command.slice(POSIX_HOOK_ASYNC_FLAG.length)
    return { rest, hasPaneExit: false, paneExitReply: undefined, nonRuntimeHomeOnly: false }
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
  ctx: PowerShellOwnershipDeps,
  parsers: PosixCommandParsers
): boolean {
  if (isHistoricalCursorPermissionCommand(command, ctx)) {
    return true
  }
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
  const rt = parseOrcaRuntimeHomeCommand(stripped.rest)
  if (rt) {
    const [missing, winScript, psInv, psFb, winFallback, posix, scriptBase] = rt
    if (stripped.nonRuntimeHomeOnly || !parsers.isManagedScriptPath(winScript, ctx.scriptNames)) {
      return false
    }
    const homeFb = parseRuntimeHomeFallback(missing)
    const winFb = sameRuntimeHomeFallbacks(
      parseOrcaPosixFallback(psFb),
      parseOrcaPosixFallback(winFallback)
    )
    const posixBranch = parseManagedPosixIfWrapper(posix, ctx, parsers, {
      runtimeHome: true,
      exactRawPath: `"\${HOME-}/.orca/agent-hooks/${scriptBase}.sh"`
    })
    const fb = sameRuntimeHomeFallbacks(
      sameRuntimeHomeFallbacks(homeFb, winFb),
      posixBranch?.fallback ?? null
    )
    return (
      fb !== null &&
      isManagedPowerShellEncodedCommand(psInv, ctx, fb.reply ?? null) &&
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
