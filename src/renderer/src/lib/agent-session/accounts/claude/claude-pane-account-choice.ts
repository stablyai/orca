/** One Claude terminal's account, and the move of that terminal alone to another account. */
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AppState } from '@/store/types'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type {
  ClaudeSessionAccount,
  ClaudeSessionMoveResult,
  ClaudeSessionTerminal
} from '../../../../../../shared/agent-accounts/claude/claude-session-move'
import { isWslLane, localClaudePanes, type LocalClaudePane } from './claude-pane-inventory'

export type ClaudeAccountMovePane = {
  paneKey: string
  /** Why no move is offered; null when one may be. Whether Orca knows the terminal's conversation
   *  is main's to say: the renderer's row may not name it yet. */
  blocked: 'wsl-terminal' | 'agent-teams' | null
}

const MOVE_TIMEOUT_MS = 60_000

/** This host's Claude terminal in `tabId`: `leafId`'s pane, else the active pane, else the only
 *  pane of an unsplit tab. Null when none runs or ran Claude, or the pane is on another machine;
 *  a tab's menu never restarts a split other than the one it names. */
export function findClaudeAccountMovePane(
  state: AppState,
  tabId: string,
  leafId?: string | null
): ClaudeAccountMovePane | null {
  const panes: LocalClaudePane[] = []
  for (const pane of localClaudePanes(state, { kind: 'local' }, { runtime: 'host' })) {
    if (pane.tabId === tabId) {
      panes.push(pane)
    }
  }
  const layout = state.terminalLayoutsByTabId[tabId]
  const pane = leafId
    ? panes.find((candidate) => candidate.leafId === leafId)
    : (panes.find((candidate) => candidate.leafId === layout?.activeLeafId) ??
      (layout?.root?.type === 'split' ? undefined : panes[0]))
  if (!pane) {
    return null
  }
  return {
    paneKey: makePaneKey(pane.tabId, pane.leafId),
    blocked: isWslLane(pane.laneKey) ? 'wsl-terminal' : pane.agentTeams ? 'agent-teams' : null
  }
}

/** Where the terminal's conversation runs, as main reads it: a move shows there at once, in every
 *  window, while Claude's row still names the old transcript until its next hook. */
export function readClaudePaneAccount(paneKey: string): Promise<ClaudeSessionAccount> {
  return callRuntimeRpc<ClaudeSessionAccount>({ kind: 'local' }, 'accounts.claudeSessionAccount', {
    paneKey
  })
}

export function moveClaudePaneToAccount(args: {
  paneKey: string
  accountId: string | null
  stopWork?: boolean
  sessionId: string
  terminal: ClaudeSessionTerminal
}): Promise<ClaudeSessionMoveResult> {
  return callRuntimeRpc<ClaudeSessionMoveResult>(
    { kind: 'local' },
    'accounts.moveClaudeSession',
    {
      paneKey: args.paneKey,
      accountId: args.accountId,
      ...(args.stopWork ? { stopWork: true } : {}),
      sessionId: args.sessionId,
      terminal: args.terminal
    },
    { timeoutMs: MOVE_TIMEOUT_MS }
  )
}
