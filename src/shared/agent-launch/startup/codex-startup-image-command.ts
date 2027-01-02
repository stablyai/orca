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

const SHARED_SERVER_ARGS: ReadonlySet<string> = new Set(CODEX_SHARED_SERVER_ARGS)
const POWERSHELL_CLIP_ARGS = '@orcaClipArgs'
const POWERSHELL_CMD_SHIM = /\.(?:bat|cmd)$/i

function posixPrefix(imageHint: boolean, hideArg: boolean): string {
  const script = [
    'c=$1; shift',
    imageHint &&
      `if [ "$${ORCA_IMAGE_PROTOCOL_ENV}" = ${ORCA_IMAGE_PROTOCOL_VALUE} ] && [ -z "\${KITTY_WINDOW_ID+x}" ]; then export KITTY_WINDOW_ID=${CODEX_KITTY_WINDOW_ID}; fi`,
    `if [ "$${REMOTE_VIEWER_CLIPBOARD_ENV}" = 1 ] && [ -z "\${SSH_CONNECTION+x}" ] && [ -z "\${SSH_CLIENT+x}" ] && [ -z "\${SSH_TTY+x}" ]; then export SSH_CONNECTION='${CODEX_REMOTE_VIEWER_SSH_CONNECTION}'; fi`,
    hideArg &&
      `if [ "$SSH_CONNECTION" = '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}' ]; then set -- -c "${CLEAR_SSH_MARKER_ARG}" "$@"; fi`,
    'exec "$c" "$@"'
  ]
    .filter(Boolean)
    .join('; ')
  return `/bin/sh -c ${quoteStartupArg(script, 'posix')} orca-codex `
}

function powerShellWrapper(imageHint: boolean, hideArg: boolean, cmdShim: boolean) {
  const hide = cmdShim
    ? `if ((Get-Variable PSNativeCommandArgumentPassing -ValueOnly -ea 0) -eq 'Standard') { @('-c', "${CLEAR_SSH_MARKER_ARG}") } else { @('-c', '"${CLEAR_SSH_MARKER_ARG.replaceAll("'", "''")}"') }`
    : `@('-c', "${CLEAR_SSH_MARKER_ARG}")`
  const setup = [
    imageHint &&
      `$orcaKitty = $env:${ORCA_IMAGE_PROTOCOL_ENV} -ceq '${ORCA_IMAGE_PROTOCOL_VALUE}' -and -not (Test-Path Env:KITTY_WINDOW_ID); if ($orcaKitty) { $env:KITTY_WINDOW_ID = '${CODEX_KITTY_WINDOW_ID}' }`,
    `$orcaClip = $env:${REMOTE_VIEWER_CLIPBOARD_ENV} -eq '1' -and -not (Test-Path Env:SSH_CONNECTION) -and -not (Test-Path Env:SSH_CLIENT) -and -not (Test-Path Env:SSH_TTY); if ($orcaClip) { $env:SSH_CONNECTION = '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}' }`,
    hideArg &&
      `$orcaClipArgs = if ($orcaClip -or $env:SSH_CONNECTION -ceq '${CODEX_REMOTE_VIEWER_SSH_CONNECTION}') { ${hide} } else { @() }`
  ]
    .filter(Boolean)
    .join('; ')
  const cleanup = [
    imageHint && 'if ($orcaKitty) { Remove-Item Env:KITTY_WINDOW_ID -ea 0 }',
    'if ($orcaClip) { Remove-Item Env:SSH_CONNECTION -ea 0 }'
  ]
    .filter(Boolean)
    .join('; ')
  return {
    prefix: `& { ${setup}; try { `,
    suffix: ` } finally { ${cleanup} } }`,
    hasClipArgs: hideArg
  }
}

const POSIX_PREFIXES = [true, false].flatMap((image) =>
  [true, false].map((hide) => posixPrefix(image, hide))
)
const POWERSHELL_WRAPPERS = [true, false].flatMap((image) => [
  powerShellWrapper(image, true, false),
  powerShellWrapper(image, true, true),
  powerShellWrapper(image, false, false)
])

/** Bare Codex uses the interactive shell function. Scope image and clipboard hints for literal targets that bypass it. */
export function withCodexStartupImageCommand(
  command: string,
  shell: AgentStartupShell,
  options?: { includeImageHint?: boolean }
): string {
  // cmd has no interactive setlocal scope. Keep its existing startup command and quoting.
  if (shell === 'cmd') {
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
  const includeImageHint = options?.includeImageHint ?? true
  const includeHideArg = !parsed.tokens
    .slice(index + 1)
    .some((arg) => SHARED_SERVER_ARGS.has(arg) || arg.startsWith('--remote='))
  if (shell === 'powershell') {
    if (executable.toLowerCase() === 'codex' || parsed.tokens.includes('--%')) {
      return command
    }
    const wrapper = powerShellWrapper(
      includeImageHint,
      includeHideArg,
      POWERSHELL_CMD_SHIM.test(executable)
    )
    const executableEnd = parsed.spans[index].end
    const invocation = includeHideArg
      ? `${command.slice(0, executableEnd)} ${POWERSHELL_CLIP_ARGS}${command.slice(executableEnd)}`
      : command
    return `${wrapper.prefix}${withPowerShellCallOperator(invocation, shell)}${wrapper.suffix}`
  }
  if (index === 0 && executable === 'codex') {
    return command
  }
  const start = parsed.spans[index].start
  return `${command.slice(0, start)}${posixPrefix(includeImageHint, includeHideArg)}${command.slice(start)}`
}

/** Recognize the original startup executable and flags through the generated command. */
export function unwrapCodexStartupImageCommand(command: string): string {
  const trimmed = command.trimStart()
  for (const prefix of POSIX_PREFIXES) {
    if (trimmed.startsWith(prefix)) {
      return trimmed.slice(prefix.length)
    }
  }
  for (const wrapper of POWERSHELL_WRAPPERS) {
    if (command.startsWith(wrapper.prefix) && command.endsWith(wrapper.suffix)) {
      const inner = command.slice(wrapper.prefix.length, -wrapper.suffix.length)
      return wrapper.hasClipArgs ? inner.replace(` ${POWERSHELL_CLIP_ARGS}`, '') : inner
    }
  }
  return command
}
