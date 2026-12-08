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

/** Resolves `--account` (an id, email or label) to the saved Claude account id, or undefined. */
export async function readClaudeLaunchAccountFlag(
  flags: Flags,
  client: RuntimeClient
): Promise<string | undefined> {
  if (!flags.has('account')) {
    return undefined
  }
  return resolveClaudeAccountId(client, getRequiredStringFlag(flags, 'account'))
}
