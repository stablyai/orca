import { quotePosixShell } from '../../../../shared/shell/launch/shell-argument-quoting'
import { HOOK_PARENT_CAPTURE } from '../scripts/hook-process-capture'
import {
  buildPosixPaneEarlyExitCommand,
  buildPosixPaneGuardTest,
  POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND,
  POSIX_HOOK_STDIN_DRAIN_COMMAND
} from '../scripts/hook-stdin-contract'

// Read by the hook script: the entry runs async, so its output is ignored and nothing waits on it.
export const POSIX_HOOK_ASYNC_FLAG = 'export ORCA_HOOK_ASYNC=1; '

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
  const fileGuards = [`[ -f ${quoted} ]`, `[ -r ${quoted} ]`, `[ -x ${quoted} ]`]
  const drain = options.stdinMayStayOpen
    ? POSIX_HOOK_STDIN_BACKGROUND_DRAIN_COMMAND
    : POSIX_HOOK_STDIN_DRAIN_COMMAND
  if (options.fallbackStdout !== undefined) {
    // Keep the base pane-guarded drain wrapper on reply-printing hooks until a release ships early-exit recognition.
    const guards = [buildPosixPaneGuardTest({ acceptScrubSafeAlias: true }), ...fileGuards].join(
      ' && '
    )
    const fallback = `printf '%s\\n' ${quotePosixShell(options.fallbackStdout)}; ${drain}`
    return `if ${guards}; then ${invocation}; else ${fallback}; fi`
  }
  const paneExit = buildPosixPaneEarlyExitCommand({ acceptScrubSafeAlias: true })
  return `${paneExit}; if ${fileGuards.join(' && ')}; then ${invocation}; else ${drain}; fi`
}
