import { escapeTerminalControlCharacters } from '../../shared/terminal/output/terminal-control-character-escape'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import type { CliErrorContext } from '../output/cli-error-context'

export function terminalHandleRecovery(
  code: string | undefined,
  error: unknown,
  context: CliErrorContext
): { terminalHandle?: string; nextSteps: string[] } | undefined {
  const terminalCommand = context.commandPath?.[0] === 'terminal'
  const selector = context.terminalSelector
  if (!terminalCommand && !selector) {
    return undefined
  }
  // Older hosts flatten a missing split source into a generic RPC error.
  const missingSplit =
    terminalCommand &&
    context.commandPath?.[1] === 'split' &&
    (code === 'terminal_split_source_not_found' ||
      (error instanceof Error && error.message === 'terminal_split_source_not_found'))
  if (code !== 'terminal_handle_stale' && !missingSplit) {
    return undefined
  }

  const command = resolveInvokedCliCommand()
  const nextSteps: string[] = []
  // worker-start validates both the target and the coordinator, even when --from is implicit.
  const workerStart =
    context.commandPath?.[0] === 'orchestration' && context.commandPath[1] === 'worker-start'
  const terminalHandle =
    selector && !workerStart ? escapeTerminalControlCharacters(selector.value, true) : undefined
  if (selector && (workerStart || terminalHandle)) {
    const server = terminalListServerFlag(selector.serverFlag, selector.environmentId)
    const check = terminalHandle
      ? `No live terminal matches --terminal ${JSON.stringify(terminalHandle)} on this server.`
      : 'Check both the worker and coordinator terminal handles.'
    nextSteps.push(`${check} Run \`${command} terminal list${server}\` to see the current handles.`)
  }
  if (context.remoteServerSelected === false) {
    nextSteps.push(
      `Terminal handles belong to the Quibo server that issued them. If this handle came from a paired server (for example \`${command} terminal list --environment <server>\`), pass the same --environment <server> to this command.`
    )
  }
  return nextSteps.length ? { terminalHandle, nextSteps } : undefined
}

function terminalListServerFlag(flag?: string, environmentId?: string): string {
  if (!flag) {
    return ''
  }
  if (escapeTerminalControlCharacters(flag, true) === flag) {
    return ` ${flag}`
  }
  // Escaping controls inside a quoted name would select a different server.
  return environmentId && escapeTerminalControlCharacters(environmentId, true) === environmentId
    ? ` --environment ${quoteCliCommandArgument(environmentId)}`
    : ' --environment <same server>'
}
