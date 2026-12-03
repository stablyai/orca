// Who is in the Hotel and what can be said about them: one resident per observed agent session or
// agent-kind subagent, keyed by host-scoped session identity; missing evidence stays unknown.
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentRowState } from '../../../../../shared/agent-status/presentation/agent-row-decay-state'
import { agentVerdictDisplayMark } from '../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import { hotelSessionState, hotelSubagentState } from './hotel-resident-state'
import type { AgentChildDisplayState } from '../../../../../shared/agent-status/child-work/agent-status-child-work-display'

export type HotelState = 'working' | 'idle' | 'needs-you' | 'waiting-external' | 'unknown'

/** Why a resident has its state, so the card can say it in words. */
export type HotelStateReason =
  | 'working'
  | 'background-work'
  | 'background-wait'
  /** Waiting for your answer or approval (Orca's `waiting`). */
  | 'awaiting-input'
  /** Stuck until you step in, e.g. to sign in (Orca's `blocked`). */
  | 'blocked'
  | 'finished-turn'
  | 'stale'
  | 'disconnected'
  | 'not-live'
  | 'unconfirmed'
  | 'title-only'
  | 'not-observed'

/** The bot a session works for; distinct from the session and from the provider it runs on. */
export type HotelResidentBot = { id: string; name: string; color?: string }

export type HotelSourceSubagent = {
  id: string
  name: string
  agentType?: string
  kind: string
  displayState: AgentChildDisplayState
  settled: boolean
}

/** One top-level agent row the window observes, before identity collapse. */
export type HotelSourceSession = {
  paneKey: string
  hostId: string
  hostAvailable: boolean
  projectId: string
  projectName: string
  worktreeId: string
  worktreeName: string
  workspaceKind: 'worktree' | 'folder'
  tabId: string
  leafId: string | null
  agentType: string
  /** The session's own name (an orchestration display name or the chat's name), when it has one. */
  sessionName?: string
  /** The conversation's title, the fallback name. */
  conversationTitle?: string
  /** The task the shared card names (an orchestration task title, else the prompt); '' when none. */
  task: string
  /** Row status from the shared row contract (stale rows already decayed). */
  rowState: AgentRowState
  /** Hook/status row; null for agents seen only through a terminal title. */
  entry: AgentStatusEntry | null
  /** Chat session id when the row is a structured chat. */
  chatSessionId: string | null
  hasLivePty: boolean
  /** Contact with its paired host began again since this evidence, and the host has not confirmed
   *  this state. */
  reconfirming?: true
  /** Put to sleep by the owner's Sleep (its row carries the pane's sleep, or its chat is asleep):
   *  hidden from the office by default and only counted. */
  asleep?: true
  /** The window's own orchestration parent, when the parent pane is also observed. */
  parentPaneKey?: string
  bot?: HotelResidentBot
  subagents: readonly HotelSourceSubagent[]
}

export type HotelReveal = {
  worktreeId: string
  tabId: string
  leafId: string | null
  executionHostId: string
}

export type HotelResident = {
  key: string
  kind: 'session' | 'subagent'
  hostId: string
  name: string
  fullName: string
  state: HotelState
  reason: HotelStateReason
  verdict?: 'failed' | 'interrupted' | 'unconfirmed'
  task: string | null
  /** What a live session reports doing or waiting on right now (its current tool input). */
  activity?: string
  agentType: string
  model?: string
  projectId: string
  projectName: string
  worktreeId: string
  worktreeName: string
  workspaceKind: 'worktree' | 'folder'
  parentKey?: string
  bot?: HotelResidentBot
  /** How many panes show this resident; more than one means duplicates collapsed. */
  paneCount: number
  reveal: HotelReveal
  /** Identities mail may name this resident by, all on its own host. */
  addresses: {
    orcaSessionIds: string[]
    terminalHandles: string[]
    paneKeys: string[]
  }
  /** Last reliable observation kept while its host is unavailable. */
  retainedSince?: number
}

/** Host-scoped session identity: the Orca session, else the pane. */
export function hotelSessionKey(
  source: Pick<HotelSourceSession, 'hostId' | 'paneKey' | 'entry' | 'chatSessionId'>
): string {
  // Only Orca's own session id names a session. A provider conversation id exists for exact resume
  // and two live sessions may resume the same one, so it never merges residents; a pane without an
  // Orca id is its own resident.
  const sessionId = source.entry?.orcaSessionId ?? source.chatSessionId
  if (sessionId) {
    return `${source.hostId}|session:${sessionId}`
  }
  return `${source.hostId}|pane:${source.paneKey}`
}

function preferPrimary(a: HotelSourceSession, b: HotelSourceSession): HotelSourceSession {
  // A chat shows the conversation itself; otherwise the most recently reported pane leads.
  if (Boolean(a.chatSessionId) !== Boolean(b.chatSessionId)) {
    return a.chatSessionId ? a : b
  }
  return (b.entry?.updatedAt ?? 0) > (a.entry?.updatedAt ?? 0) ? b : a
}

/** Only a current state may carry a current operation; an old tool line is not news. */
function activityOf(state: HotelState, entry: AgentStatusEntry | null): string | undefined {
  if (state !== 'working' && state !== 'needs-you' && state !== 'waiting-external') {
    return undefined
  }
  return entry?.toolInput?.trim() || undefined
}

function sessionDisplayName(source: HotelSourceSession): string {
  // A prompt is the task, not a name; an unnamed session goes by its agent.
  return source.sessionName?.trim() || source.conversationTitle?.trim() || source.agentType
}

/** Every observed session and live agent-kind subagent, duplicates across panes collapsed per host. */
export function buildHotelResidents(
  sources: readonly HotelSourceSession[],
  now: number
): HotelResident[] {
  const groups = new Map<string, HotelSourceSession[]>()
  for (const source of sources) {
    const key = hotelSessionKey(source)
    const group = groups.get(key)
    if (group) {
      group.push(source)
    } else {
      groups.set(key, [source])
    }
  }
  const keyByPane = new Map<string, string>()
  for (const [key, group] of groups) {
    for (const source of group) {
      keyByPane.set(`${source.hostId}|${source.paneKey}`, key)
    }
  }
  const residents: HotelResident[] = []
  for (const [key, group] of groups) {
    const primary = group.reduce(preferPrimary)
    const { state, reason } = hotelSessionState(primary, now)
    const entry = primary.entry
    const verdict = entry ? agentVerdictDisplayMark(entry) : null
    const activity = activityOf(state, entry)
    const parentKey = group
      .map((source) =>
        source.parentPaneKey ? keyByPane.get(`${source.hostId}|${source.parentPaneKey}`) : undefined
      )
      .find((candidate) => candidate !== undefined && candidate !== key)
    const fullName = sessionDisplayName(primary)
    const reveal: HotelReveal = {
      worktreeId: primary.worktreeId,
      tabId: primary.tabId,
      leafId: primary.leafId,
      executionHostId: primary.hostId
    }
    residents.push({
      key,
      kind: 'session',
      hostId: primary.hostId,
      name: fullName,
      fullName,
      state,
      reason,
      ...(verdict ? { verdict } : {}),
      task: primary.task.trim() || null,
      ...(activity ? { activity } : {}),
      agentType: primary.agentType,
      ...(entry?.model ? { model: entry.model } : {}),
      projectId: primary.projectId,
      projectName: primary.projectName,
      worktreeId: primary.worktreeId,
      worktreeName: primary.worktreeName,
      workspaceKind: primary.workspaceKind,
      ...(parentKey ? { parentKey } : {}),
      ...(primary.bot ? { bot: primary.bot } : {}),
      paneCount: group.length,
      reveal,
      addresses: {
        orcaSessionIds: unique(
          group.flatMap((source) =>
            [source.entry?.orcaSessionId, source.chatSessionId].filter(isString)
          )
        ),
        terminalHandles: unique(
          group.flatMap((source) => [source.entry?.terminalHandle].filter(isString))
        ),
        paneKeys: unique(group.map((source) => source.paneKey))
      }
    })
    const seenChildren = new Set<string>()
    for (const source of group) {
      // Each pane's children are judged by that pane's own parent observation.
      const parent = {
        state: source === primary ? { state, reason } : hotelSessionState(source, now),
        observation: source.entry?.subagentObservation
      }
      for (const child of source.subagents) {
        // Only agents count; a settled owner kept for its live work is not itself working.
        if (child.kind !== 'agent' || child.settled || seenChildren.has(child.id)) {
          continue
        }
        seenChildren.add(child.id)
        const childState = hotelSubagentState(child, parent)
        const childName = child.name.trim() || child.agentType || primary.agentType
        residents.push({
          key: `${key}|sub:${child.id}`,
          kind: 'subagent',
          hostId: primary.hostId,
          name: childName,
          fullName: childName,
          ...childState,
          task: null,
          agentType: child.agentType ?? primary.agentType,
          projectId: primary.projectId,
          projectName: primary.projectName,
          worktreeId: primary.worktreeId,
          worktreeName: primary.worktreeName,
          workspaceKind: primary.workspaceKind,
          parentKey: key,
          ...(primary.bot ? { bot: primary.bot } : {}),
          paneCount: 1,
          reveal,
          addresses: { orcaSessionIds: [], terminalHandles: [], paneKeys: [] }
        })
      }
    }
  }
  return disambiguateNames(residents)
}

/** Same-named residents get a numbered suffix, in key order so the numbers stay put. */
function disambiguateNames(residents: HotelResident[]): HotelResident[] {
  const byName = new Map<string, HotelResident[]>()
  for (const resident of residents) {
    const list = byName.get(resident.fullName)
    if (list) {
      list.push(resident)
    } else {
      byName.set(resident.fullName, [resident])
    }
  }
  for (const list of byName.values()) {
    if (list.length < 2) {
      continue
    }
    list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    list.forEach((resident, index) => {
      resident.name = `${resident.fullName} (${index + 1})`
    })
  }
  return residents
}

function isString(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.length > 0
}

function unique(values: string[]): string[] {
  return [...new Set(values)]
}
