import { ORCHESTRATION_TRACE_RUN_ID } from '#shared/orchestration/orchestration-run-pagination'
import type { ParsedArgs } from '../arguments/args'
import { RuntimeClientError } from '../runtime/connection/types'
import { PLUGIN_AUTHORING_KEYS } from '../plugins/plugin-handler-groups'

// Extra positional arguments enter the command path, which help and normal errors can echo.
function isRunTrace({
  commandPath,
  flags
}: {
  commandPath: readonly string[]
  flags?: ReadonlyMap<string, string | boolean>
}): boolean {
  return flags?.has('otlp') === true && commandPath.includes('orchestration')
}

export function checkTrace(parsed: ParsedArgs, commandArgv: readonly string[]) {
  if (!isRunTrace(parsed)) {
    return
  }
  const id = parsed.flags.get('id')
  // The normal parser keeps the last selector. Never silently switch a trace export to another Run.
  if (
    typeof id !== 'string' ||
    !ORCHESTRATION_TRACE_RUN_ID.test(id) ||
    parsed.flags.get('otlp') !== true ||
    ['help', 'json', 'full', 'removed', 'cursor'].some((flag) => parsed.flags.has(flag)) ||
    commandArgv.filter((arg) => /^--id(?:=|$)/.test(arg)).length !== 1 ||
    commandArgv.filter((arg) => /^--(?:environment|pairing-code)(?:=|$)/.test(arg)).length > 1 ||
    commandArgv.filter((arg) => /^--otlp(?:=|$)/.test(arg)).length !== 1
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Supply one Run ID, at most one host selector and no other output flags.'
    )
  }
}

/** Commands that act only on this machine: dispatch ignores --environment / --pairing-code for them, and help does not offer them. */
export function ignoresRemoteSelection(
  commandPath: readonly string[],
  flags?: ReadonlyMap<string, string | boolean>
): boolean {
  return (
    commandPath[0] === 'account' ||
    commandPath[0] === 'auth' ||
    commandPath[0] === 'artifacts' ||
    commandPath[0] === 'environment' ||
    // A trace reads only this host unless the user explicitly selected another one.
    (isRunTrace({ commandPath, flags }) &&
      !flags?.has('environment') &&
      !flags?.has('pairing-code')) ||
    // Google sign-ins belong to this machine's Orca; the handler refuses explicit remote flags.
    commandPath[0] === 'google' ||
    // Paired servers come from the local store; routing SSH lookup would mix two machines in one list.
    commandPath.join(' ') === 'host list' ||
    // Removes ids that `host list` printed from this runtime; an ambient selection must not retarget it.
    commandPath.join(' ') === 'host rm' ||
    commandPath[0] === 'serve' ||
    // Only `--new-window` acts on the local desktop window manager; plain `orca open --environment` reports remote status.
    (commandPath[0] === 'open' && flags?.get('new-window') === true) ||
    // `agent hooks` configures this machine; `status` targets a remote host only when explicitly asked.
    (commandPath[0] === 'agent' &&
      commandPath[1] === 'hooks' &&
      !(
        commandPath[2] === 'status' &&
        (flags?.has('environment') === true || flags?.has('pairing-code') === true)
      )) ||
    // The bridge reaches the Orca its entry pins; an agent's inherited selection must not reroute it.
    (commandPath[0] === 'mcp' && commandPath[1] !== 'list') ||
    commandPath[0] === 'vm' ||
    // Windows belong to this machine's Orca; the handler refuses explicit remote flags.
    commandPath[0] === 'window' ||
    commandPath[0] === 'agent-context' ||
    commandPath[0] === 'profile' ||
    // Authoring works on local files; the handler refuses explicit remote flags.
    PLUGIN_AUTHORING_KEYS.includes(commandPath.join(' ')) ||
    // Skill installs write this machine's agent folders; the handler refuses explicit remote flags.
    (commandPath[0] === 'skills' && ['install', 'update'].includes(commandPath[1] ?? ''))
  )
}
