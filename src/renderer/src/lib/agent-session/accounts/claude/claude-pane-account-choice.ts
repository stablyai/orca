/** One Claude terminal's account, and the move of that terminal alone to another account. */
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import type { AppState } from '@/store/types'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import {
  resolveClaudePaneFolder,
  type ClaudePaneFolder
} from '../../../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type {
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState
} from '../../../../../../shared/agent-accounts/managed-account-types'
import type { ClaudeSessionMoveResult } from '../../../../../../shared/agent-accounts/claude/claude-session-move'
import { isWslLane, localClaudePanes, type LocalClaudePane } from './claude-pane-inventory'

export type ClaudeAccountMovePane = {
  paneKey: string
  transcriptPath: string | undefined
  /** Why no move is offered; null when one is. */
  blocked: 'wsl-terminal' | 'agent-teams' | 'no-session' | null
}

const MOVE_TIMEOUT_MS = 60_000

/** This host's Claude terminal in `tabId`: `leafId`'s pane, else the active pane, else the tab's
 *  first Claude pane. Null when none runs or ran Claude, or the pane is on another machine. */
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
  const activeLeafId = state.terminalLayoutsByTabId[tabId]?.activeLeafId
  const pane = leafId
    ? panes.find((candidate) => candidate.leafId === leafId)
    : (panes.find((candidate) => candidate.leafId === activeLeafId) ?? panes[0])
  if (!pane) {
    return null
  }
  return {
    paneKey: makePaneKey(pane.tabId, pane.leafId),
    transcriptPath: pane.transcriptPath,
    blocked: isWslLane(pane.laneKey)
      ? 'wsl-terminal'
      : pane.agentTeams
        ? 'agent-teams'
        : pane.resumable
          ? null
          : 'no-session'
  }
}

// Moves this window made, until a hook names the restarted terminal's own transcript.
const movedPanes = new Map<
  string,
  { accountId: string | null; transcriptPath: string | undefined }
>()

/** Notes that `pane` now runs on `accountId`: its launch-seeded row keeps the old transcript, and
 *  so the old folder, until Claude's first hook in the restarted terminal. */
export function rememberClaudePaneMove(
  pane: ClaudeAccountMovePane,
  accountId: string | null
): void {
  movedPanes.set(pane.paneKey, { accountId, transcriptPath: pane.transcriptPath })
}

/** The account the pane's conversation runs on, from the folder its transcript sits in. */
export function resolveClaudeAccountMovePaneFolder(
  saved: readonly ClaudeManagedAccount[],
  pane: ClaudeAccountMovePane,
  host: ClaudeRateLimitAccountsState
): ClaudePaneFolder | undefined {
  const moved = movedPanes.get(pane.paneKey)
  if (moved && moved.transcriptPath === pane.transcriptPath) {
    return moved.accountId === null
      ? { kind: 'system-default' }
      : { kind: 'account', accountId: moved.accountId }
  }
  return resolveClaudePaneFolder(pane.transcriptPath, saved, host, getRendererAppPlatform())
}

export function moveClaudePaneToAccount(args: {
  paneKey: string
  accountId: string | null
  stopWork?: boolean
}): Promise<ClaudeSessionMoveResult> {
  return callRuntimeRpc<ClaudeSessionMoveResult>(
    { kind: 'local' },
    'accounts.moveClaudeSession',
    {
      paneKey: args.paneKey,
      accountId: args.accountId,
      ...(args.stopWork ? { stopWork: true } : {})
    },
    { timeoutMs: MOVE_TIMEOUT_MS }
  )
}
