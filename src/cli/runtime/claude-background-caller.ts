import { readCallerPaneKey } from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { TerminalRpcResults } from '../../shared/rpc-contract/terminal/terminal-rpc-results'
import type { RuntimeClient } from './client'
import { isPaneRemintUnavailableError } from './connection/client-error-code'

const PANE_IDENTITY_ENV = [
  'ORCA_TERMINAL_HANDLE',
  'ORCA_PANE_KEY',
  'ORCA_AGENT_PANE',
  'ORCA_TAB_ID',
  'ORCA_WORKTREE_ID',
  'ORCA_WORKSPACE_ID'
] as const

let borrowedPaneIdentityDropped = false
let unansweredPaneCheck: { error: unknown } | null = null

/** True once this run dropped another pane's identity, so no command guesses another terminal for it. */
export function wasBorrowedPaneIdentityDropped(): boolean {
  return borrowedPaneIdentityDropped
}

/** Rethrows why Orca never said whose pane this is, so an outage does not read as a missing identity. */
export function throwUnansweredPaneCheck(): void {
  if (unansweredPaneCheck) {
    throw unansweredPaneCheck.error
  }
}

/** Claude Code's daemon gives every background session the env of the pane that started the daemon
 *  (#59285). Only Orca can tell whether that pane is also where this session came from. */
export async function dropBorrowedPaneIdentity(
  env: NodeJS.ProcessEnv,
  loadLocalClient: () => Promise<Pick<RuntimeClient, 'call'>>
): Promise<void> {
  borrowedPaneIdentityDropped = false
  unansweredPaneCheck = null
  if (!env.CLAUDE_JOB_DIR || readInjectedAgentSessionId(env)) {
    return
  }
  const inherited = PANE_IDENTITY_ENV.filter((key) => env[key])
  if (inherited.length === 0 || (await isCallersOwnPane(env, loadLocalClient))) {
    return
  }
  for (const key of inherited) {
    delete env[key]
  }
  borrowedPaneIdentityDropped = true
}

async function isCallersOwnPane(
  env: NodeJS.ProcessEnv,
  loadLocalClient: () => Promise<Pick<RuntimeClient, 'call'>>
): Promise<boolean> {
  const paneKey = readCallerPaneKey(env)
  const conversationId = env.CLAUDE_CODE_SESSION_ID
  if (!paneKey || !conversationId) {
    return false
  }
  try {
    const client = await loadLocalClient()
    const { result } = await client.call<TerminalRpcResults['terminal.resolvePane']>(
      'terminal.resolvePane',
      { paneKey, conversationId },
      { timeoutMs: 10_000 }
    )
    // Older hosts ignore the question.
    return result.conversationCameFromPane === true
  } catch (error) {
    if (!isPaneRemintUnavailableError(error)) {
      unansweredPaneCheck = { error }
    }
    return false
  }
}
