// What a workspace teammate (a share caller whose Orca works in the agent's workspaces) is listed: the
// one place that scopes every list and stream to the `AgentWorkspaceSet`, the agent's home and its workers'
// worktrees. It narrows what the host lists, never what it lets them do there; the owner gets null.
import {
  agentHasWorkspace,
  type AgentWorkspaceSet
} from '../../runtime/workspaces/process-listing/agent-workspace-set'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { removedTabList } from '../../runtime/session-tabs/publication/removed-tab-lists'
import type { RpcContext } from '../../runtime/rpc/core'
import type { AgentActivityOrchestrationResult } from '#shared/rpc-contract/agent-activity/agent-activity-params'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { toWireWorkspaceId } from '../../runtime/session-tabs/person/person-workspace-target'
import { agentsSeenBy, botShareSeesChat } from './bot-share-chats'
import { chatWorkspaceOf } from './teammate-client-events'
import {
  openTracker,
  readTeammateWorkspaceSet,
  workspaceTeammateOf
} from './agent-workspace-tracker'

// `getWorktreePs`'s own default page.
const DEFAULT_PS_LIMIT = 200

/** A chats-only teammate's and a team Member's file reads stay in the agent's home folder; the rest of
 *  the workspace tier reads every workspace as the owner does, so it is never held to that folder. */
export function folderConfinedTeammateOf(
  context: Pick<RpcContext, 'callerScope'>
): BotShareCallerScope | null {
  const scope = context.callerScope
  return scope?.kind === 'bot-share' && (scope.member || scope.workspaceTier !== true)
    ? scope
    : null
}

/** One request's lists, each kept to the agent's workspaces; null for anyone but a workspace teammate. */
export async function teammateWorkspaceLists(
  context: Pick<RpcContext, 'callerScope' | 'runtime'>
): Promise<TeammateWorkspaceLists | null> {
  const scope = workspaceTeammateOf(context)
  if (!scope) {
    return null
  }
  const set = await readTeammateWorkspaceSet(context.runtime.parts.catalog, scope)
  return teammateWorkspaceListsOf(set)
}

export type TeammateWorkspaceLists = ReturnType<typeof teammateWorkspaceListsOf>

function teammateWorkspaceListsOf(set: AgentWorkspaceSet) {
  const has = (id: string | null | undefined) => agentHasWorkspace(set, id)
  return {
    set,
    has,
    /** A `worktree.ps` page read unlimited: the agent's rows, their count, then the first `limit`
     *  (the listing's own default when absent). */
    psRows: <
      P extends {
        worktrees: readonly { worktreeId: string }[]
        totalCount: number
        truncated: boolean
      }
    >(
      page: P,
      limit = DEFAULT_PS_LIMIT
    ): P => {
      const worktrees = page.worktrees.filter((row) => has(row.worktreeId))
      return {
        ...page,
        worktrees: worktrees.slice(0, limit),
        totalCount: worktrees.length,
        truncated: worktrees.length > limit
      }
    }
  }
}

/** The host's worker nesting for the panes and chats they see in the agent's workspaces; null for anyone but a
 *  workspace teammate. It names no revision: those workspaces can change while the nesting doesn't. */
export async function teammateAgentOrchestration(
  context: Pick<RpcContext, 'callerScope' | 'runtime'>
): Promise<AgentActivityOrchestrationResult | null> {
  const { catalog, crew, records } = context.runtime.parts
  const sees = agentsSeenBy(context) ?? (() => true)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const revision = catalog.worktreeCatalog.revision()
    const lists = await teammateWorkspaceLists(context)
    if (!lists) {
      return null
    }
    // A workspace taken off the agent during the scan is still in this set.
    if (catalog.worktreeCatalog.revision() !== revision) {
      continue
    }
    const isTheirs = (paneKey: string): boolean => {
      const sessionId = chatPaneKeySessionId(paneKey)
      const workspaceId = sessionId
        ? chatWorkspaceOf(sessionId)
        : records.getTerminalWorktreeIdForPaneKey(paneKey)
      return !!workspaceId && lists.has(toWireWorkspaceId(workspaceId)) && sees(paneKey)
    }
    const answer = crew.readAgentOrchestrationSince()
    if (!answer.unchanged) {
      return {
        contexts: nestingOnly(answer.contexts, isTheirs),
        ...(answer.restoredContexts
          ? { restoredContexts: nestingOnly(answer.restoredContexts, isTheirs) }
          : {})
      }
    }
  }
  // An empty answer would clear the reader's nesting; a failed read keeps it and is asked again.
  throw new Error('workspaces_changed')
}

/** The edges with both ends in the share, without titles, names or handles: a worker there can have
 *  been started from the owner's other work. */
function nestingOnly(
  contexts: Record<string, AgentStatusOrchestrationContext>,
  isTheirs: (paneKey: string) => boolean
): Record<string, AgentStatusOrchestrationContext> {
  const theirs = (paneKey: string | undefined) =>
    paneKey !== undefined && isTheirs(paneKey) ? paneKey : undefined
  const edges: Record<string, AgentStatusOrchestrationContext> = {}
  for (const [paneKey, context] of Object.entries(contexts)) {
    const parentPaneKey = theirs(context.parentPaneKey)
    const restoredParentPaneKey = theirs(context.restoredParentPaneKey)
    if (!isTheirs(paneKey) || (!parentPaneKey && !restoredParentPaneKey)) {
      continue
    }
    edges[paneKey] = {
      taskId: context.taskId,
      dispatchId: context.dispatchId,
      // Without it a reader takes a finished worker for a running one.
      ...(context.dispatchStatus ? { dispatchStatus: context.dispatchStatus } : {}),
      ...(parentPaneKey ? { parentPaneKey } : {}),
      ...(restoredParentPaneKey ? { restoredParentPaneKey } : {})
    }
  }
  return edges
}

/** A tab stream's scope for a workspace teammate, once the set is read: the home's own tabs, its
 *  census kept to the agent's, and its tab changes registered to run in order after any re-read
 *  they wait on: the agent's worktrees' as they are, and for one `shown` holds that left, its removal.
 *  Null for anyone else. */
export async function openTeammateTabStream(
  context: Pick<RpcContext, 'callerScope' | 'runtime' | 'signal'>,
  shown: ReadonlyMap<string, unknown>
) {
  const tracker = await openTracker(context)
  if (!tracker) {
    return null
  }
  const { tabs } = context.runtime.parts
  // The newest list of each workspace that left the agent, for when it comes back.
  const withheld = new Map<string, () => void>()
  tracker.onMoved(() => {
    for (const [worktree, send] of withheld) {
      if (tracker.has(worktree)) {
        withheld.delete(worktree)
        send()
      }
    }
  })
  return {
    census: <I extends { snapshots: readonly { worktree: string }[] }>(inventory: I): I => ({
      ...inventory,
      snapshots: inventory.snapshots.filter((snapshot) => tracker.has(snapshot.worktree))
    }),
    onMobileSessionTabsChanged: ((listener, ...rest) =>
      tabs.onMobileSessionTabsChanged(
        (snapshot, ...args) =>
          tracker.after(() => {
            if (tracker.has(snapshot.worktree)) {
              listener(snapshot, ...args)
            } else if (shown.has(snapshot.worktree) || withheld.has(snapshot.worktree)) {
              // It left the agent: whatever changed there, they only hear once that its list is gone.
              withheld.set(snapshot.worktree, () => listener(snapshot, ...args))
              if (shown.has(snapshot.worktree)) {
                listener(removedTabList(snapshot.worktree), ...args)
              }
            }
          }),
        ...rest
      )) satisfies typeof tabs.onMobileSessionTabsChanged,
    dispose: () => tracker.dispose()
  }
}

/** A chat status stream's filter for a workspace teammate: the chats they see in the agent's workspaces. */
export async function openTeammateChatFilter(
  context: Pick<RpcContext, 'callerScope' | 'runtime' | 'signal'>
) {
  const tracker = await openTracker(context)
  return tracker
    ? {
        listed: (sessionId: string) =>
          tracker.has(chatWorkspaceOf(sessionId)) &&
          botShareSeesChat(context.runtime, tracker.scope, sessionId),
        after: (work: () => void) => tracker.after(work),
        dispose: () => tracker.dispose()
      }
    : null
}
