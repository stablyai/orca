import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import type { RuntimeClient } from './client'

/** The same `--environment` the command ran with, for the next command it suggests (never prints a pairing secret). */
export function followUpEnvironmentFlag(
  flags: Map<string, string | boolean>,
  client: Pick<RuntimeClient, 'environmentSelector'>
): string {
  const env = flags.get('environment')
  if (typeof env === 'string' && env.length > 0) {
    return ` --environment ${quoteCliCommandArgument(env)}`
  }
  if (typeof flags.get('pairing-code') === 'string') {
    return ''
  }
  return client.environmentSelector
    ? ` --environment ${quoteCliCommandArgument(client.environmentSelector)}`
    : ''
}

export function followUpPairingCodeNote(flags: Map<string, string | boolean>): string {
  const env = flags.get('environment')
  return !(typeof env === 'string' && env.length > 0) &&
    typeof flags.get('pairing-code') === 'string'
    ? ' (pass the same --pairing-code)'
    : ''
}
