import { getRequiredStringFlag } from '../arguments/flags'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { AGENT_LAUNCH_CLAUDE_ACCOUNT_RUNTIME_CAPABILITY } from '../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { resolveClaudeAccountId } from './account-selection'

type Flags = Map<string, string | boolean>

// An older host strips the account and starts Claude on its own selection, so the CLI refuses
// instead of sending a pick that would be silently ignored.
export const CLAUDE_LAUNCH_ACCOUNT_UNSUPPORTED_MESSAGE =
  'This Orca host cannot start Claude on a chosen account. Update Orca on the execution host, or omit --account.'

export function assertClaudeLaunchAccountCapability(capabilities: readonly string[]): void {
  if (!capabilities.includes(AGENT_LAUNCH_CLAUDE_ACCOUNT_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('incompatible_runtime', CLAUDE_LAUNCH_ACCOUNT_UNSUPPORTED_MESSAGE)
  }
}

/** Saved Claude account ids are UUIDs; the printed recovery commands carry one. */
const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Resolves `--account` (an id, email or label) to the saved Claude account id, or undefined. A
 *  replay asks for a launch already sent, whose account may be gone since: it sends an id as is,
 *  before any lookup could match it to another account's label, and passes any other value
 *  through when no account matches. The host answers only if it names the id the launch recorded. */
export async function readClaudeLaunchAccountFlag(
  flags: Flags,
  client: RuntimeClient
): Promise<string | undefined> {
  if (!flags.has('account')) {
    return undefined
  }
  const value = getRequiredStringFlag(flags, 'account')
  const replay = flags.has('retry-launch') || flags.has('retry-request')
  if (replay && ACCOUNT_ID.test(value)) {
    return value
  }
  try {
    return await resolveClaudeAccountId(client, value)
  } catch (error) {
    if (replay) {
      return value
    }
    throw error
  }
}
