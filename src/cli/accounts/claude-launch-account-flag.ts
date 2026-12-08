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

/** Resolves `--account` (an id, email or label) to the saved Claude account id, or undefined. A
 *  replay asks for a launch already sent, whose account may be gone since: it passes the value
 *  through, and the host answers only if it names the id the launch recorded. */
export async function readClaudeLaunchAccountFlag(
  flags: Flags,
  client: RuntimeClient
): Promise<string | undefined> {
  if (!flags.has('account')) {
    return undefined
  }
  const value = getRequiredStringFlag(flags, 'account')
  try {
    return await resolveClaudeAccountId(client, value)
  } catch (error) {
    if (flags.has('retry-launch') || flags.has('retry-request')) {
      return value
    }
    throw error
  }
}

/** `args` with `--account` naming the resolved id, so a printed recovery command replays by it. */
export function withClaudeAccountIdArgs(args: readonly string[], accountId: string): string[] {
  return args.flatMap((arg, index) => {
    if (arg.startsWith('--account=')) {
      return [`--account=${accountId}`]
    }
    return index > 0 && args[index - 1] === '--account' ? [accountId] : [arg]
  })
}
