// A chat or terminal a person moved to another workspace still runs in the checkout it started in.
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { parsePtySessionId } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { splitWorktreeIdForFilesystem, worktreeIdsEqual } from '#shared/worktree/id'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { openUsageLimitChats } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import { agentSessionPinnedLaunchDirectory } from '../../runtime/agent-session/records/agent-session-record-launch-directory'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { WorkspaceOverviewPart } from '../../runtime/workspaces/process-listing/workspace-overview-part'

const WORKTREE_PS_LIMIT = 100_000

type PlacedPane = { paneKey: string; ptyId?: string; workspaceId: string; folder: string }

type SessionStore = Pick<RuntimeStore, 'getWorkspaceSession'>

/** This host's open chats and terminals whose own folder is on record. */
function listPlacedPanes(store: SessionStore | null | undefined): PlacedPane[] {
  const panes: PlacedPane[] = []
  const chats = getStructuredAgentSessionHost()?.deps.store
  for (const sessionId of chats ? openUsageLimitChats(chats) : []) {
    const record = chats?.getRecord(sessionId)
    const folder = record && agentSessionPinnedLaunchDirectory(record)
    if (folder && record.location.executionHostId === LOCAL_EXECUTION_HOST_ID) {
      const { workspaceId } = record.location
      panes.push({ paneKey: chatPaneKey(sessionId), workspaceId, folder })
    }
  }
  const session = store?.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)
  for (const [workspaceId, tabs] of Object.entries(session?.tabsByWorktree ?? {})) {
    for (const tab of tabs) {
      const layout = session?.terminalLayoutsByTabId?.[tab.id]
      for (const [leafId, ptyId] of Object.entries(layout?.ptyIdsByLeafId ?? {})) {
        const moved = layout?.movedPtyIdsByLeafId?.[leafId] === ptyId
        const startedIn = moved ? parsePtySessionId(ptyId).worktreeId : null
        // A moved tab restarts in the folder it came from, under a new terminal id.
        const folder = startedIn
          ? splitWorktreeIdForFilesystem(startedIn)?.worktreePath
          : tab.startupCwd
        if (folder && isTerminalLeafId(leafId)) {
          panes.push({ paneKey: makePaneKey(tab.id, leafId), ptyId, workspaceId, folder })
        }
      }
    }
  }
  return panes
}

function panesMovedFrom(panes: readonly PlacedPane[], worktreeId: string): PlacedPane[] {
  const checkout = splitWorktreeIdForFilesystem(worktreeId)?.worktreePath
  return checkout === undefined
    ? []
    : panes.filter(
        ({ workspaceId, folder }) =>
          !worktreeIdsEqual(workspaceId, worktreeId) && isPathInsideOrEqual(checkout, folder)
      )
}

/** Pty id -> pane key of the terminals that run in this checkout from another workspace. */
export function movedTerminalPanes(
  store: SessionStore | null | undefined,
  worktreeId: string
): Map<string, string> {
  return new Map(
    panesMovedFrom(listPlacedPanes(store), worktreeId).flatMap(({ ptyId, paneKey }) =>
      ptyId ? [[ptyId, paneKey] as const] : []
    )
  )
}

/** Adds the agents that moved away from each workspace to its row, so one rule judges both. */
export async function addMovedAgents(
  store: SessionStore | null | undefined,
  overview: Pick<WorkspaceOverviewPart, 'getWorktreePs'>,
  summaries: readonly RuntimeWorktreePsSummary[]
): Promise<void> {
  const panes = listPlacedPanes(store)
  const movedKeys = summaries.map(
    ({ worktreeId }) => new Set(panesMovedFrom(panes, worktreeId).map(({ paneKey }) => paneKey))
  )
  if (movedKeys.every((keys) => keys.size === 0)) {
    return
  }
  const { worktrees } = await overview.getWorktreePs(WORKTREE_PS_LIMIT, true, false, undefined, {
    agentInventory: true
  })
  const rows = worktrees.flatMap(({ agents }) => agents)
  for (const [index, summary] of summaries.entries()) {
    const listed = new Set(summary.agents.map(({ paneKey }) => paneKey))
    const moved = rows.filter(
      ({ paneKey }) => movedKeys[index]?.has(paneKey) && !listed.has(paneKey)
    )
    summary.agents = [...summary.agents, ...moved]
  }
}
