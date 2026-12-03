// The Hotel's guest list: every top-level agent row the window observes (local workspaces and every
// paired or SSH host it mirrors, with or without an open tab here), read from the dashboard's sources.
import type { DashboardCard } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { DashboardAgentRow } from '../../dashboard/rows/dashboard-agent-row'
import type { HotelResidentBot, HotelSourceSession, HotelSourceSubagent } from './hotel-residents'

export const HOTEL_LOCAL_HOST_ID = LOCAL_EXECUTION_HOST_ID

export type HotelBot = HotelResidentBot

export type HotelInventoryInput = {
  cards: readonly DashboardCard[]
  /** The shared row projection for one workspace: top-level rows and their child rows. */
  rowsForWorktree: (worktreeId: string) => readonly DashboardAgentRow[]
  /** Tabs whose terminal is live now (the renderer's live-PTY map is authoritative). */
  liveTabIds: ReadonlySet<string>
  /** Whether the host answers now; a host that does not is never claimed live. */
  isHostAvailable: (hostId: string) => boolean
  /** The bot a session belongs to: its own chat, or a workspace under a bot's home. */
  botFor: (args: {
    hostId: string
    worktreeId: string
    chatSessionId: string | null
  }) => HotelBot | undefined
  childName: (row: NonNullable<DashboardAgentRow['childRow']>) => string
  /** The bot whose home this workspace is. Bots are listed as bots, never as a project: their homes
   *  share one zone named `botHomes`, each home a cluster named after its bot. */
  botHomeOf: (args: { hostId: string; worktreeId: string }) => { name: string } | undefined
  botHomes: string
  /** Whether Sleep has put this chat to sleep. */
  isChatAsleep: (paneKey: string) => boolean
}

/** The zone every bot home on a host shares. */
export const HOTEL_BOT_HOMES_PROJECT_ID = 'hotel:bot-homes'

function subagentsByParent(
  rows: readonly DashboardAgentRow[],
  childName: HotelInventoryInput['childName']
): Map<string, HotelSourceSubagent[]> {
  const byParent = new Map<string, HotelSourceSubagent[]>()
  for (const row of rows) {
    const child = row.childRow
    const parentPaneKey = row.activationPaneKey
    if (row.rowSource !== 'subagent' || !child || !parentPaneKey) {
      continue
    }
    const list = byParent.get(parentPaneKey) ?? []
    list.push({
      id: child.id,
      name: childName(child),
      ...(child.agentType ? { agentType: child.agentType } : {}),
      kind: child.kind,
      displayState: child.displayState,
      settled: child.settled
    })
    byParent.set(parentPaneKey, list)
  }
  return byParent
}

export function buildHotelSources(input: HotelInventoryInput): HotelSourceSession[] {
  const rowsByWorktree = new Map<string, readonly DashboardAgentRow[]>()
  const childrenByWorktree = new Map<string, Map<string, HotelSourceSubagent[]>>()
  const sources: HotelSourceSession[] = []
  for (const card of input.cards) {
    let rows = rowsByWorktree.get(card.worktreeId)
    if (!rows) {
      rows = input.rowsForWorktree(card.worktreeId)
      rowsByWorktree.set(card.worktreeId, rows)
    }
    const row = rows.find((candidate) => candidate.paneKey === card.paneKey)
    if (!row) {
      continue
    }
    let children = childrenByWorktree.get(card.worktreeId)
    if (!children) {
      children = subagentsByParent(rows, input.childName)
      childrenByWorktree.set(card.worktreeId, children)
    }
    const hostId = card.executionHostId ?? HOTEL_LOCAL_HOST_ID
    const chatSessionId = chatPaneKeySessionId(row.paneKey)
    // A title-derived row (startedAt 0) carries a synthetic entry; it is evidence of a title only.
    const titleOnly = row.startedAt === 0
    // The owner's Sleep marks the pane's own row (or the chat) as asleep; nothing else does.
    const asleep =
      row.entry.paneSleep !== undefined ||
      (chatSessionId !== null && input.isChatAsleep(row.paneKey))
    const bot = input.botFor({ hostId, worktreeId: card.worktreeId, chatSessionId })
    const home = input.botHomeOf({ hostId, worktreeId: card.worktreeId })
    sources.push({
      paneKey: row.paneKey,
      hostId,
      hostAvailable: input.isHostAvailable(hostId),
      projectId: home ? HOTEL_BOT_HOMES_PROJECT_ID : card.repoId,
      projectName: home ? input.botHomes : card.repoName,
      worktreeId: card.worktreeId,
      worktreeName: home ? home.name : card.worktreeName,
      workspaceKind: card.workspaceKind ?? 'worktree',
      tabId: card.tabId,
      leafId: card.leafId,
      agentType: row.agentType,
      ...(row.entry.orchestration?.displayName
        ? { sessionName: row.entry.orchestration.displayName }
        : {}),
      ...(card.conversationName ? { conversationTitle: card.conversationName } : {}),
      task: card.task,
      rowState: row.state,
      entry: titleOnly ? null : row.entry,
      chatSessionId,
      hasLivePty: input.liveTabIds.has(row.tab.id),
      ...(card.parentPaneKey ? { parentPaneKey: card.parentPaneKey } : {}),
      ...(bot ? { bot } : {}),
      ...(asleep ? { asleep: true } : {}),
      subagents: children.get(row.paneKey) ?? []
    })
  }
  return sources
}

export type HotelHostInfo = { id: string; label: string; available: boolean }

/** Every computer the window lists, whether each answers now, and what to call it. */
export function hotelHosts(args: {
  runtimeEnvironments: readonly { id: string; name: string }[]
  isRuntimeConnected: (environmentId: string) => boolean
  sshTargets: ReadonlyMap<string, string>
  isSshConnected: (targetId: string) => boolean
  hostLabels: ReadonlyMap<string, string>
  localLabel: string
}): Map<string, HotelHostInfo> {
  const hosts = new Map<string, HotelHostInfo>()
  hosts.set(HOTEL_LOCAL_HOST_ID, {
    id: HOTEL_LOCAL_HOST_ID,
    label: args.localLabel,
    available: true
  })
  for (const environment of args.runtimeEnvironments) {
    const id = toRuntimeExecutionHostId(environment.id)
    hosts.set(id, {
      id,
      label: args.hostLabels.get(id) ?? environment.name,
      available: args.isRuntimeConnected(environment.id)
    })
  }
  for (const [targetId, label] of args.sshTargets) {
    const id = toSshExecutionHostId(targetId)
    hosts.set(id, {
      id,
      label: args.hostLabels.get(id) ?? label,
      available: args.isSshConnected(targetId)
    })
  }
  return hosts
}

/** Whether a host answers, for a host id the catalog may spell differently than the card did. */
export function isHotelHostAvailable(
  hosts: ReadonlyMap<string, HotelHostInfo>,
  hostId: string
): boolean {
  const known = hosts.get(hostId)
  if (known) {
    return known.available
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'local') {
    return true
  }
  // A host the window does not list cannot be shown as answering.
  return false
}
