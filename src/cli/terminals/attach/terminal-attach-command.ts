import type { RuntimeTerminalRead } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { CommandHandler } from '../../dispatch/dispatch'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError } from '../../runtime/connection/types'
import { followUpServerFlag } from '../../hosts/remote-server-selection'
import { getTerminalHandle } from '../terminal-selector'
import { runTerminalAttach } from './terminal-attach-session'

export const terminalAttachHandler: CommandHandler = async ({ flags, client, cwd, json }) => {
  if (json) {
    throw new RuntimeClientError(
      'invalid_argument',
      '`orca terminal attach` is interactive and has no --json form. Use `orca terminal read --json` to read output.'
    )
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new RuntimeClientError(
      'invalid_argument',
      '`orca terminal attach` needs an interactive terminal on stdin and stdout. Use `orca terminal read` or `orca terminal send` from scripts.'
    )
  }
  const terminal = await getTerminalHandle(flags, cwd, client)
  // Mirroring a terminal into itself feeds its output back forever; handles are unique across hosts.
  if (process.env.ORCA_TERMINAL_HANDLE === terminal) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Refusing to attach ${terminal} to itself. Pass --terminal <handle> for another terminal (see \`orca terminal list\`).`
    )
  }
  const readOnly = flags.get('read-only') === true
  const { outcome, refusedKeys, unconfirmedKeys } = await runTerminalAttach(
    client,
    terminal,
    readOnly
  )
  // Follow-ups must reach the same host, or they look for the terminal on the wrong one.
  const server = followUpServerFlag(flags)
  const target = `--terminal ${terminal}${server ? ` ${server}` : ''}`
  const reattach = `orca terminal attach ${target}`
  if (refusedKeys > 0) {
    process.stderr.write(
      `${refusedKeys} input batch(es) were not delivered: another client was driving ${terminal} or its input was paused.\n`
    )
  }
  if (unconfirmedKeys > 0) {
    process.stderr.write(
      `Orca did not confirm the last input before the attach ended; it may or may not have reached ${terminal}. Check its screen before typing it again.\n`
    )
  }
  switch (outcome.kind) {
    case 'detached':
      process.stdout.write(`Detached from ${terminal}; it keeps running. Reattach: ${reattach}\n`)
      return
    case 'ended':
      process.stdout.write(`${await describeEnd(client, terminal)}\n`)
      return
    case 'no-process':
      process.stdout.write(
        `${terminal} has no live process to attach to. Its last output is in \`orca terminal read ${target}\`.\n`
      )
      process.exitCode = 1
      return
    case 'disconnected':
      process.stderr.write(
        `Lost the connection to Orca. ${terminal} is not stopped by this; reattach when Orca is reachable: ${reattach}\n`
      )
      process.exitCode = 1
      return
    case 'cancelled':
      process.stdout.write(`Cancelled before attaching to ${terminal}.\n`)
      process.exitCode = 130
      return
    case 'error':
      throw outcome.error
  }
}

async function describeEnd(client: RuntimeClient, terminal: string): Promise<string> {
  try {
    const read = await client.call<{ terminal: RuntimeTerminalRead }>('terminal.read', {
      terminal,
      limit: 1
    })
    if (read.result.terminal.status === 'exited') {
      return `The process in ${terminal} exited.`
    }
  } catch {
    // The terminal may be gone entirely; the generic message below still holds.
  }
  return `The stream for ${terminal} ended: its process exited or the terminal was closed or replaced.`
}

export const TERMINAL_ATTACH_HANDLERS: Record<string, CommandHandler> = {
  'terminal attach': terminalAttachHandler
}
