import { getOptionalStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getTerminalHandle } from './terminal-selector'

function setAttention(asks: boolean): CommandHandler {
  return async ({ flags, client, cwd, json }) => {
    const named = getOptionalStringFlag(flags, 'terminal')
    // A hook means its own terminal, whichever one is in front; a handle from this machine names nothing on a server.
    const own = client.isRemote ? undefined : process.env.ORCA_TERMINAL_HANDLE?.trim()
    const usesDefault = !named || named === 'active'
    const terminal =
      usesDefault && own
        ? own
        : await getTerminalHandle(
            usesDefault ? new Map([...flags].filter(([flag]) => flag !== 'terminal')) : flags,
            cwd,
            client
          )
    const label = getOptionalStringFlag(flags, 'label')
    const result = await client.call('terminal.setUserAttention', {
      terminal,
      attention: asks ? (label ? { label } : {}) : null
    })
    if (asks && !result.result.applied) {
      throw new RuntimeClientError(
        'terminal_has_no_agent',
        `Orca has no agent row for ${terminal} to show this on. Agents inside tmux are not supported.`
      )
    }
    printResult(result, json, () => (asks ? `Asked for you on ${terminal}` : `Cleared ${terminal}`))
  }
}

export const ATTENTION_HANDLERS: Record<string, CommandHandler> = {
  'attention set': setAttention(true),
  'attention clear': setAttention(false)
}
