// Whether a person asked for a scope's list now. The panel's entry list also runs when the scope
// follows the active workspace or its worktrees change under it. Navigation without a gesture, a
// launch restoring History, or a worktree change is no person's use of an idle host: a poll. A
// click into a workspace on that host is a person's gesture and may wake it, as renderer RPC's
// app-wide gesture rule (runtime-rpc-call.ts) lets any call made then.
import { hasRecentUserGestureFor } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import {
  parseExecutionHostId,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'

const HOST_MENU_CHOICE_MS = 5_000
let hostMenuChoice: { scope: ExecutionHostScope; at: number } | null = null

/** The person picked this host in the panel's host menu. */
export function noteAiVaultHostScopeChosen(scope: ExecutionHostScope, now = Date.now()): void {
  hostMenuChoice = { scope, at: now }
}

/** Picked in the host menu a moment ago, or a click or key while its host owns the focused
 *  workspace (opening the panel there): the same gesture rule renderer RPC uses to wake a host. */
export function isAiVaultScopeListAskedByPerson(
  scope: ExecutionHostScope,
  now = Date.now()
): boolean {
  if (hostMenuChoice?.scope === scope && now - hostMenuChoice.at < HOST_MENU_CHOICE_MS) {
    return true
  }
  const host = parseExecutionHostId(scope)
  return host?.kind === 'runtime' && hasRecentUserGestureFor(host.environmentId)
}

export function resetAiVaultHostScopeChoiceForTests(): void {
  hostMenuChoice = null
}
