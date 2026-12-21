import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import {
  buildPosixPaneEarlyExitCommand,
  buildPosixPaneGuardTest,
  MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS,
  POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND
} from '../scripts/hook-stdin-contract'

// Global hooks also fire outside Orca; the alias covers agents that scrub the key.
// Default-form variables survive Grok prechecks.
export const POSIX_ORCA_PANE_GUARD = buildPosixPaneGuardTest({ acceptScrubSafeAlias: true })

// Read by the hook script: the entry runs async, so its output is ignored and nothing waits on it.
export const POSIX_HOOK_ASYNC_FLAG = 'export ORCA_HOOK_ASYNC=1; '

/** Exact leading pane early-exit prefixes Orca emits on POSIX command wrappers. */
export const POSIX_PANE_EARLY_EXIT_PREFIXES: readonly string[] = [false, true].flatMap(
  (acceptScrubSafeAlias) => [
    `${buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias })}; `,
    ...MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS.map(
      (fallbackStdout) =>
        `${buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias, fallbackStdout })}; `
    )
  ]
)

/** Places an admitted-only setup prefix after any leading pane early-exit guard. */
export function insertAfterPosixPaneEarlyExit(command: string, setupPrefix: string): string {
  for (const exitPrefix of POSIX_PANE_EARLY_EXIT_PREFIXES) {
    if (command.startsWith(exitPrefix)) {
      return `${exitPrefix}${setupPrefix}${command.slice(exitPrefix.length)}`
    }
  }
  return `${setupPrefix}${command}`
}

// Missing scripts must become silent no-ops rather than fail every tool call.
export function wrapPosixHookCommand(
  scriptPath: string,
  env: Record<string, string> = {},
  // Gate events treat silence as denial, so outside-Orca exits and missing scripts emit the exact neutral reply.
  options: { fallbackStdout?: string; stdinMayStayOpen?: boolean; captureParent?: boolean } = {}
): string {
  // Keep arbitrary paths literal across shell metacharacters.
  const quoted = quotePosixShell(scriptPath)
  const envPrefix = Object.entries(env)
    .map(([key, value]) => `${key}=${quotePosixShell(value)}`)
    .join(' ')
  const parentCapture = options.captureParent ? HOOK_PARENT_CAPTURE : ''
  const invocation = envPrefix
    ? `${parentCapture}${envPrefix} /bin/sh ${quoted}`
    : `${parentCapture}/bin/sh ${quoted}`
  const drain = options.stdinMayStayOpen
    ? POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND
    : POSIX_HOOK_STDIN_DRAIN_COMMAND
  const fallback =
    options.fallbackStdout === undefined
      ? drain
      : `printf '%s\\n' ${quotePosixShell(options.fallbackStdout)}; ${drain}`
  const paneExit = buildPosixPaneEarlyExitCommand({
    acceptScrubSafeAlias: true,
    fallbackStdout: options.fallbackStdout
  })
  const fileGuards = [`[ -f ${quoted} ]`, `[ -r ${quoted} ]`, `[ -x ${quoted} ]`]
  return `${paneExit}; if ${fileGuards.join(' && ')}; then ${invocation}; else ${fallback}; fi`
}
