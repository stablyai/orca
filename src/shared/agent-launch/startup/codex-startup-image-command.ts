import {
  CODEX_REMOTE_VIEWER_SSH_CONNECTION,
  REMOTE_VIEWER_CLIPBOARD_ENV
} from '../../clipboard/remote-viewer-clipboard-env'
import {
  CLEAR_SSH_MARKER_ARG,
  CODEX_SHARED_SERVER_ARGS
} from '../../shell/launch/agents/codex-shell-function'
import {
  CODEX_KITTY_WINDOW_ID,
  ORCA_IMAGE_PROTOCOL_ENV,
  ORCA_IMAGE_PROTOCOL_VALUE
} from '../../terminal/images/terminal-image-protocol'
import { extractLeadingEnvAssignments } from '../../shell/launch/command-environment'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import { withPowerShellCallOperator } from './powershell-call-operator'

export const CODEX_EXECUTABLE = /^codex(\.(exe|cmd|bat|ps1))?$/i

type CodexStartupCommandOptions = {
  includeKittyHint?: boolean
  includeSshMarker?: boolean
}

const SHARED_SERVER_ARG_RE = new RegExp(`^(${CODEX_SHARED_SERVER_ARGS.join('|')}|--remote=.*)$`)
const POWERSHELL_SSH_ARGS_TOKEN = ' @orcaSshArgs'
const POWERSHELL_CLEAR_ARGS_LITERAL = `@('-c', "${CLEAR_SSH_MARKER_ARG}")`
const POWERSHELL_CMD_CLEAR_ARGS_LITERAL =
  `if (Get-Command __OrcaEscapeNativeArgs -ea 0) { ` +
  `@(__OrcaEscapeNativeArgs 'codex.cmd' ${POWERSHELL_CLEAR_ARGS_LITERAL}) ` +
  `} else { ${POWERSHELL_CLEAR_ARGS_LITERAL} }`

const POSIX_KITTY_SNIPPET = `if [ "$${ORCA_IMAGE_PROTOCOL_ENV}" = ${ORCA_IMAGE_PROTOCOL_VALUE} ] && [ -z "\${KITTY_WINDOW_ID+x}" ]; then export KITTY_WINDOW_ID=${CODEX_KITTY_WINDOW_ID}; fi; `
const POSIX_SSH_SNIPPET =
  `__orca_exe=$1; shift; ` +
  `if [ "$${REMOTE_VIEWER_CLIPBOARD_ENV}" = 1 ] && [ -z "\${SSH_CONNECTION+x}" ] && [ -z "\${SSH_TTY+x}" ]; then export SSH_CONNECTION='${CODEX_REMOTE_VIEWER_SSH_CONNECTION}'; fi; ` +
  `__orca_id=\${ORCA_CODEX_ISOLATE:-1}; ` +
  `for __orca_a in "$@"; do case "$__orca_a" in ${CODEX_SHARED_SERVER_ARGS.join('|')}|--remote=*) __orca_id=0 ;; esac; done; ` +
  `if [ "$__orca_id" != 0 ] && [ "\${SSH_CONNECTION:-}" = '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}' ]; then set -- -c "${CLEAR_SSH_MARKER_ARG}" "$@"; fi; ` +
  `exec "$__orca_exe" "$@"`

function buildPosixPrefix(includeKittyHint: boolean, includeSshMarker: boolean): string {
  const script =
    (includeKittyHint ? POSIX_KITTY_SNIPPET : '') +
    (includeSshMarker ? POSIX_SSH_SNIPPET : 'exec "$@"')
  return `/bin/sh -c ${quoteStartupArg(script, 'posix')} orca-codex `
}

const POSIX_PREFIXES = [
  buildPosixPrefix(true, true),
  buildPosixPrefix(true, false),
  buildPosixPrefix(false, true)
]

function buildPowerShellWrapper(
  includeKittyHint: boolean,
  includeSshMarker: boolean,
  clearArgsLiteral?: string
): readonly [prefix: string, suffix: string, hasSshArgsToken: boolean] {
  const setup: string[] = []
  const cleanup: string[] = []
  if (includeKittyHint) {
    setup.push(
      `$orcaKitty = $env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}' -and -not (Test-Path Env:KITTY_WINDOW_ID)`,
      `if ($orcaKitty) { $env:KITTY_WINDOW_ID = '${CODEX_KITTY_WINDOW_ID}' }`
    )
  }
  if (includeSshMarker) {
    setup.push(
      `$orcaSsh = $env:${REMOTE_VIEWER_CLIPBOARD_ENV} -eq '1' -and -not (Test-Path Env:SSH_CONNECTION) -and -not (Test-Path Env:SSH_TTY)`
    )
    if (clearArgsLiteral) {
      setup.push(
        `$orcaSshClear = $env:ORCA_CODEX_ISOLATE -ne '0' -and ($orcaSsh -or $env:SSH_CONNECTION -ceq '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}')`,
        `$orcaSshArgs = if ($orcaSshClear) { ${clearArgsLiteral} } else { @() }`
      )
    }
    setup.push(`if ($orcaSsh) { $env:SSH_CONNECTION = '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}' }`)
    cleanup.push('if ($orcaSsh) { Remove-Item Env:SSH_CONNECTION }')
  }
  if (includeKittyHint) {
    cleanup.push('if ($orcaKitty) { Remove-Item Env:KITTY_WINDOW_ID }')
  }
  return [
    `& { ${setup.join('; ')}; try { `,
    ` } finally { ${cleanup.join('; ')} } }`,
    Boolean(includeSshMarker && clearArgsLiteral)
  ]
}

const POWERSHELL_WRAPPERS = [
  buildPowerShellWrapper(true, true, POWERSHELL_CLEAR_ARGS_LITERAL),
  buildPowerShellWrapper(true, true, POWERSHELL_CMD_CLEAR_ARGS_LITERAL),
  buildPowerShellWrapper(true, true),
  buildPowerShellWrapper(true, false),
  buildPowerShellWrapper(false, true, POWERSHELL_CLEAR_ARGS_LITERAL),
  buildPowerShellWrapper(false, true, POWERSHELL_CMD_CLEAR_ARGS_LITERAL),
  buildPowerShellWrapper(false, true)
]

/** Bare Codex uses the interactive shell function. Scope hints and the remote-viewer SSH marker for literal targets that bypass it. */
export function withCodexStartupImageCommand(
  command: string,
  shell: AgentStartupShell,
  options?: CodexStartupCommandOptions
): string {
  const includeKittyHint = options?.includeKittyHint ?? true
  const includeSshMarker = options?.includeSshMarker ?? true
  // cmd has no interactive setlocal scope. Keep its existing startup command and quoting.
  if (shell === 'cmd' || (!includeKittyHint && !includeSshMarker)) {
    return command
  }
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok || /[\r\n]/.test(command)) {
    return command
  }
  const firstSpan = parsed.spans[0]
  const first = firstSpan && command.slice(firstSpan.start, firstSpan.end)
  const hasCallOperator =
    shell === 'powershell' ? first === '&' : first === 'command' || first === 'exec'
  const envCommand = shell === 'posix' && first === 'env'
  const index = envCommand
    ? parsed.tokens.length - extractLeadingEnvAssignments(parsed.tokens.slice(1)).rest.length
    : Number(hasCallOperator)
  const executable = parsed.tokens[index]
  if (
    !executable ||
    !CODEX_EXECUTABLE.test(executable.split(/[\\/]/).at(-1) ?? '') ||
    parsed.spans
      .slice(shell === 'powershell' && hasCallOperator ? 1 : 0)
      .some((span) => span.divergesFromShell)
  ) {
    return command
  }
  if (shell === 'powershell') {
    if (executable.toLowerCase() === 'codex' || parsed.tokens.includes('--%')) {
      return command
    }
    const hasSharedServerArg = parsed.tokens
      .slice(index + 1)
      .some((arg) => SHARED_SERVER_ARG_RE.test(arg))
    const clearArgsLiteral =
      includeSshMarker && !hasSharedServerArg
        ? /\.(bat|cmd)$/i.test(executable)
          ? POWERSHELL_CMD_CLEAR_ARGS_LITERAL
          : POWERSHELL_CLEAR_ARGS_LITERAL
        : undefined
    const [prefix, suffix, hasSshArgsToken] = buildPowerShellWrapper(
      includeKittyHint,
      includeSshMarker,
      clearArgsLiteral
    )
    const exeEnd = parsed.spans[index].end
    const body = hasSshArgsToken
      ? `${command.slice(0, exeEnd)}${POWERSHELL_SSH_ARGS_TOKEN}${command.slice(exeEnd)}`
      : command
    return `${prefix}${withPowerShellCallOperator(body, shell)}${suffix}`
  }
  if (index === 0 && executable === 'codex') {
    return command
  }
  const start = parsed.spans[index].start
  return `${command.slice(0, start)}${buildPosixPrefix(includeKittyHint, includeSshMarker)}${command.slice(start)}`
}

/** Recognize the original startup executable and flags through the generated command. */
export function unwrapCodexStartupImageCommand(command: string): string {
  const trimmed = command.trimStart()
  for (const prefix of POSIX_PREFIXES) {
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length)
    }
  }
  for (const [prefix, suffix, hasSshArgsToken] of POWERSHELL_WRAPPERS) {
    if (command.startsWith(prefix) && command.endsWith(suffix)) {
      const inner = command.slice(prefix.length, -suffix.length)
      return hasSshArgsToken ? inner.replace(POWERSHELL_SSH_ARGS_TOKEN, '') : inner
    }
  }
  return command
}
