import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

/** An agent's permission hook can run this long before its title says so. */
const PERMISSION_HOOK_LEAD_MS = 5_000

type StatusChange = {
  from: AgentStatus | null
  to: AgentStatus | null
  titleBlocksHooks: boolean
  observedAtEpochMs: number | null
}

/** From when on a hook row can be about the permission wait the title now shows. */
export function notePermissionWait(
  pty: RuntimePtyWorktreeRecord,
  { from, to, titleBlocksHooks, observedAtEpochMs }: StatusChange
): void {
  if (!titleBlocksHooks && from === to) {
    return
  }
  pty.permissionWaitHookedAfterEpochMs =
    !titleBlocksHooks && to === 'permission' && observedAtEpochMs !== null
      ? Math.max(
          pty.lastAgentStatusRichInvalidatedAtEpochMs ?? 0,
          pty.lastAgentStatusStartedAtEpochMs ?? 0,
          observedAtEpochMs - PERMISSION_HOOK_LEAD_MS
        )
      : undefined
}

export function noteStatusStart(
  pty: RuntimePtyWorktreeRecord,
  { from, to, observedAtEpochMs }: StatusChange
): void {
  if (from === to) {
    return
  }
  pty.lastAgentStatusStartedAtEpochMs = observedAtEpochMs
  // Blocked or statusless titles mid-turn keep the turn; only an idle title means at rest.
  if (from === 'working' || from === 'idle') {
    pty.lastAgentStatusEndedTurn = from === 'working'
  }
  if (to === 'working') {
    pty.lastAgentStatusWorkingStartedAtEpochMs = observedAtEpochMs
  }
}

/** Hook rows from before this title no longer describe the agent. */
export function outdateHookRows(
  pty: RuntimePtyWorktreeRecord,
  { from, to, titleBlocksHooks, observedAtEpochMs }: StatusChange
): void {
  if (titleBlocksHooks || (from !== null && to !== null && from !== to)) {
    pty.lastAgentStatusRichInvalidatedAtEpochMs = observedAtEpochMs ?? Date.now()
  }
}
