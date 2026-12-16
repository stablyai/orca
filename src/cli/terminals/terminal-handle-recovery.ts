import { escapeTerminalControlCharacters } from '../../shared/terminal/output/terminal-control-character-escape'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import type { CliErrorContext } from '../output/cli-error-context'

export function terminalHandleRecovery(
  code: string | undefined,
  error: unknown,
  context: CliErrorContext
): { terminalHandle?: string; nextSteps: string[] } | undefined {
  if (context.commandPath?.[0] !== 'terminal') {
    return undefined
  }
  // Older hosts flatten a missing split source into a generic RPC error.
  const missingSplit =
    context.commandPath[1] === 'split' &&
    (code === 'terminal_split_source_not_found' ||
      (error instanceof Error && error.message === 'terminal_split_source_not_found'))
  if (code !== 'terminal_handle_stale' && !missingSplit) {
    return undefined
  }

  const command = resolveInvokedCliCommand()
  const nextSteps: string[] = []
  const selector = context.terminalSelector
  const terminalHandle = selector && escapeTerminalControlCharacters(selector.value, true)
  if (terminalHandle) {
    const server = selector?.serverFlag
      ? ` ${escapeTerminalControlCharacters(selector.serverFlag, true)}`
      : ''
    nextSteps.push(
      `No live terminal matches --terminal ${JSON.stringify(terminalHandle)} on this server. Run \`${command} terminal list${server}\` to see the current handles.`
    )
  }
  if (context.remoteServerSelected === false) {
    nextSteps.push(
      `Terminal handles belong to the Orca server that issued them. If this handle came from a paired server (for example \`${command} terminal list --environment <server>\`), pass the same --environment <server> to this command.`
    )
  }
  return nextSteps.length ? { terminalHandle, nextSteps } : undefined
}
