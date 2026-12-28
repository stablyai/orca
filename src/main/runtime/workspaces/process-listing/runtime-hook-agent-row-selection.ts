import { publishedSubmission } from './hook-live-agent-row'
import { paneAgentIdentity } from '../../../agent-hooks/server/panes/pane-agent-identity'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import {
  pickHostTurnEnd,
  pickParsedAgentStatusPayload,
  type AgentStatusEntry,
  type ParsedAgentStatusPayload,
  type TurnEndDisposition
} from '../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { ProgramStatusFacet } from '../../../../shared/program-status/facet'
import type { RuntimeTerminalAgentStatus } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { mapExplicitAgentStateToRuntimeTerminalStatus } from './runtime-worktree-status-projection'
import {
  mainAgentDoneAt,
  mainAgentState
} from '../../../../shared/agent-status/lifecycle/main-agent-status'
import { isLeadDoneUnderMonitoring } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import { publishedSessionFields } from '../../session-lifecycle/projection/published-session-fields'

/** One hook-server row projected into the shape the runtime's own readers consume. */
export type RuntimeAgentRowSnapshot = {
  observation?: AgentStatusIpcPayload['observation']
  paneSleep?: AgentStatusIpcPayload['paneSleep']
  paneKey: string
  worktreeId?: string
  tabId?: string
  connectionId: string | null
  payload: ParsedAgentStatusPayload
  stateStartedAt: number
  personSentAt?: number
  promptInteractionDigest?: string
  turnEndedAt?: number
  turnEndDisposition?: TurnEndDisposition
  updatedAt: number
  evidenceObservedAt?: number
  providerSession?: AgentProviderSessionMetadata
  executionHost?: 'shared'
  orcaSessionId?: string | null
  programStatus?: ProgramStatusFacet
}

function isLiveObservation(row: AgentStatusIpcPayload): boolean {
  if (row.structuredHost) {
    return row.restoredUnconfirmed !== true
  }
  // Restored rows cannot prove current liveness; resume-identity rows carry no status.
  if (row.restoredUnconfirmed === true || row.providerSessionOnly === true) {
    return false
  }
  const identity = paneAgentIdentity({ paneKey: row.paneKey, row })
  return identity !== null && !identity.ended
}

type HookRowJoin = {
  handles: Iterable<string>
  paneKeys: Iterable<string>
  hookRows: readonly AgentStatusIpcPayload[]
  /** Lets a restored permission wait stand while the pane's screen could still show its dialog. */
  screenMayHoldDialog?: () => boolean
  /** Lets a restored Claude background-shell hold stand while the pane's screen still lists its shells. */
  readBackgroundShells?: () => RestoredShellsReading
}

function isPermissionState(state: AgentStatusEntry['state']): boolean {
  return mapExplicitAgentStateToRuntimeTerminalStatus(state) === 'permission'
}

// No input reaches a pane while its runtime is down, so a dialog open at shutdown is still open (#35962).
export function isHeldRestoredPermission(
  row: Pick<AgentStatusIpcPayload, 'restoredUnconfirmed' | 'providerSessionOnly' | 'state'>,
  join: Pick<HookRowJoin, 'screenMayHoldDialog'>
): boolean {
  return (
    row.restoredUnconfirmed === true &&
    row.providerSessionOnly !== true &&
    isPermissionState(row.state) &&
    join.screenMayHoldDialog?.() === true
  )
}

/** What a pane's screen says of the background shells a restored Claude hold waits on: `gone`, or when a
 *  screen last listed them; null when none has since this runtime attached. */
export type RestoredShellsReading = 'gone' | { listedAt: number | null }

/** When a restored Claude background-shell hold was last evidenced; null when it does not stand. Claude sends
 *  no hook until a shell ends, so each screen that lists the shells renews the hold; the normal limit runs from the last one. */
export function restoredShellHoldEvidenceAt(
  row: Pick<
    AgentStatusIpcPayload,
    | 'restoredUnconfirmed'
    | 'providerSessionOnly'
    | 'state'
    | 'agentType'
    | 'workingMode'
    | 'mainAgent'
    | 'claudeTaskWakeupPending'
    | 'receivedAt'
    | 'evidenceObservedAt'
  >,
  readShells: (() => RestoredShellsReading) | undefined
): number | null {
  if (
    row.restoredUnconfirmed !== true ||
    row.providerSessionOnly === true ||
    row.agentType !== 'claude' ||
    !isLeadDoneUnderMonitoring(row)
  ) {
    return null
  }
  const reading = readShells?.() ?? 'gone'
  if (reading === 'gone') {
    return null
  }
  const listedAt = reading.listedAt ?? 0
  // Whole minutes, so an unchanged tab list still compares equal and is not sent again.
  const listedMinute = listedAt - (listedAt % 60_000)
  const evidenceAt = Math.max(row.evidenceObservedAt ?? row.receivedAt, listedMinute)
  return Date.now() - evidenceAt <= AGENT_STATUS_STALE_AFTER_MS ? evidenceAt : null
}

/** A caller that confirms the row on screen may accept stale rows. */
export type HookRowSelectionOptions = { ignoreStaleness?: boolean }

/** The freshest live hook row for a terminal, joined on any of its handles or pane keys. */
export function selectFreshExplicitAgentStatusRow(
  args: HookRowJoin,
  options: HookRowSelectionOptions = {}
): AgentStatusIpcPayload | null {
  const now = Date.now()
  const handles = new Set(args.handles)
  const paneKeys = new Set(args.paneKeys)
  let best: AgentStatusIpcPayload | null = null
  for (const row of args.hookRows) {
    if (!(row.terminalHandle && handles.has(row.terminalHandle)) && !paneKeys.has(row.paneKey)) {
      continue
    }
    const heldShells = restoredShellHoldEvidenceAt(row, args.readBackgroundShells) !== null
    if (
      !row.state ||
      typeof row.receivedAt !== 'number' ||
      (!row.paneSleep &&
        !heldShells &&
        !options.ignoreStaleness &&
        now - (row.evidenceObservedAt ?? row.receivedAt) > AGENT_STATUS_STALE_AFTER_MS) ||
      !(isLiveObservation(row) || heldShells || isHeldRestoredPermission(row, args))
    ) {
      continue
    }
    if (
      !best ||
      row.receivedAt > best.receivedAt ||
      (row.receivedAt === best.receivedAt && isPermissionState(row.state))
    ) {
      best = row
    }
  }
  return best
}

/** The terminal's latest hook row of any age: a turn end stays true until the agent's next report. A row bound to another terminal handle is not this one's. */
export function selectLatestAgentStatusRow(args: {
  handles: ReadonlySet<string>
  paneKey: string | null
  hookRows: readonly AgentStatusIpcPayload[]
}): AgentStatusIpcPayload | null {
  let latest: AgentStatusIpcPayload | null = null
  for (const row of args.hookRows) {
    const ownsTerminal = row.terminalHandle
      ? args.handles.has(row.terminalHandle)
      : row.paneKey === args.paneKey
    if (!ownsTerminal || !row.state || row.providerSessionOnly === true) {
      continue
    }
    if (!latest || row.receivedAt > latest.receivedAt) {
      latest = row
    }
  }
  return latest
}

/** The freshest explicit state for a terminal, joined on any of its handles or pane keys. */
export function selectFreshExplicitAgentStatus(
  args: HookRowJoin,
  options?: HookRowSelectionOptions
): {
  status: NonNullable<RuntimeTerminalAgentStatus['status']>
  updatedAt: number
  stateStartedAt: number
  /** When the main agent's own turn began; null while it rests, even if child work keeps the row working. */
  mainAgentWorkingStartedAt: number | null
  /** When the main agent's last turn ended; null while it runs or before its first. */
  mainAgentRestedAt: number | null
} | null {
  const row = selectFreshExplicitAgentStatusRow(args, options)
  if (!row) {
    return null
  }
  const stateStartedAt =
    typeof row.stateStartedAt === 'number' ? row.stateStartedAt : row.receivedAt
  return {
    status: mapExplicitAgentStateToRuntimeTerminalStatus(row.state),
    updatedAt: row.receivedAt,
    stateStartedAt,
    mainAgentWorkingStartedAt:
      mainAgentState(row) === 'working' ? (row.mainAgent?.stateStartedAt ?? stateStartedAt) : null,
    mainAgentRestedAt: row.sessionBoundary
      ? null
      : (mainAgentDoneAt({ ...row, stateStartedAt }) ?? null)
  }
}

/** Prefer the pane's own key, then its terminal binding when the pane key has moved. */
export function selectFreshAgentRowForMobileTab(args: {
  paneKey: string
  terminalHandle: string | null
  hookRows: readonly AgentStatusIpcPayload[]
}): RuntimeAgentRowSnapshot | null {
  let match: AgentStatusIpcPayload | null = null
  const now = Date.now()
  for (const row of args.hookRows) {
    if (
      !isLiveObservation(row) ||
      (!row.paneSleep &&
        now - (row.evidenceObservedAt ?? row.receivedAt) > AGENT_STATUS_STALE_AFTER_MS)
    ) {
      continue
    }
    if (row.paneKey === args.paneKey) {
      if (!match || match.paneKey !== args.paneKey || row.receivedAt > match.receivedAt) {
        match = row
      }
      continue
    }
    if (
      match?.paneKey !== args.paneKey &&
      args.terminalHandle !== null &&
      row.terminalHandle === args.terminalHandle &&
      (!match || row.receivedAt > match.receivedAt)
    ) {
      match = row
    }
  }
  if (!match) {
    return null
  }
  return {
    paneKey: match.paneKey,
    ...(match.paneSleep ? { paneSleep: match.paneSleep } : {}),
    connectionId: match.connectionId ?? null,
    ...(match.worktreeId ? { worktreeId: match.worktreeId } : {}),
    ...(match.tabId ? { tabId: match.tabId } : {}),
    payload: pickParsedAgentStatusPayload(match),
    ...(match.observation ? { observation: match.observation } : {}),
    stateStartedAt: match.stateStartedAt ?? match.receivedAt,
    ...publishedSubmission(match),
    ...pickHostTurnEnd(match),
    updatedAt: match.receivedAt,
    ...publishedSessionFields(match),
    ...(match.programStatus ? { programStatus: match.programStatus } : {}),
    ...(match.evidenceObservedAt !== undefined
      ? { evidenceObservedAt: match.evidenceObservedAt }
      : {})
  }
}
