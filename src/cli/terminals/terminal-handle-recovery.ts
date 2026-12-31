import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import type { CliErrorContext } from '../output/cli-error-context'

export function isStaleTerminalHandleError(
  code: string | undefined,
  error: unknown,
  commandPath?: readonly string[]
): boolean {
  if (code === 'terminal_handle_stale') {
    return true
  }
  // Older hosts flatten a missing split source into a generic RPC error.
  return (
    commandPath?.[0] === 'terminal' &&
    commandPath[1] === 'split' &&
    (code === 'terminal_split_source_not_found' ||
      (error instanceof Error && error.message === 'terminal_split_source_not_found'))
  )
}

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
  if (!isStaleTerminalHandleError(code, error, context.commandPath)) {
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
    const list = `Run \`${command} terminal list${server}\` to see the current handles`
    if (!terminalHandle) {
      nextSteps.push(`Check both the worker and coordinator terminal handles. ${list}.`)
    } else if (needsTerminalPane(context)) {
      // Hosts send the same code for an ended terminal and a running one that has no pane.
      nextSteps.push(
        `No terminal pane matches --terminal ${JSON.stringify(terminalHandle)} on this server. ${list}; one marked orphaned is still running but has no pane.`
      )
    } else {
      nextSteps.push(
        `No live terminal matches --terminal ${JSON.stringify(terminalHandle)} on this server. ${list}.`
      )
    }
  }
  if (context.terminalHandleServer && terminalHandle) {
    const { name, selectorFlag } = context.terminalHandleServer
    const target = name ? `paired server ${JSON.stringify(name)}` : 'the Orca on this computer'
    const instead = context.remoteServer?.flag ? ' instead' : ''
    nextSteps.push(
      `Terminal handle ${JSON.stringify(terminalHandle)} belongs to ${target}. Pass ${selectorFlag} to this command${instead}.`
    )
  } else if (context.remoteServerSelected === false) {
    nextSteps.push(
      `Terminal handles belong to the Orca server that issued them. If this handle came from a paired server (for example \`${command} terminal list --environment <server>\`), pass the same --environment <server> to this command.`
    )
  }
  return nextSteps.length ? { terminalHandle, nextSteps } : undefined
}

function needsTerminalPane({ commandPath, terminalWholeTab }: CliErrorContext): boolean {
  if (commandPath?.[0] !== 'terminal') {
    return false
  }
  const command = commandPath[1]
  return (
    command === 'split' ||
    command === 'set-pane-title' ||
    (command === 'close' && terminalWholeTab === true)
  )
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
