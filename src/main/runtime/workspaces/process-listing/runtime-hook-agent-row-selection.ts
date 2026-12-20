import { getOrcaDispatchBriefPointerDispatchId } from '../../../../shared/orchestration/workers/dispatch-brief-pointer'
import { paneAgentIdentity } from '../../../agent-hooks/server/pane-agent-identity'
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
import { mainAgentState } from '../../../../shared/agent-status/lifecycle/main-agent-status'

/** One hook-server row projected into the shape the runtime's own readers consume. */
export type RuntimeAgentRowSnapshot = {
  paneSleep?: AgentStatusIpcPayload['paneSleep']
  paneKey: string
  worktreeId?: string
  tabId?: string
  connectionId: string | null
  payload: ParsedAgentStatusPayload
  stateStartedAt: number
  turnEndedAt?: number
  turnEndDisposition?: TurnEndDisposition
  updatedAt: number
  evidenceObservedAt?: number
  providerSession?: AgentProviderSessionMetadata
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

/** The freshest live hook row for a terminal, joined on any of its handles or pane keys.
 *  A caller that confirms the row on screen may accept stale rows through `ignoreStaleness`. */
export function selectFreshExplicitAgentStatusRow(
  args: HookRowJoin,
  options: { ignoreStaleness?: boolean } = {}
): AgentStatusIpcPayload | null {
  const now = Date.now()
  const handles = new Set(args.handles)
  const paneKeys = new Set(args.paneKeys)
  let best: AgentStatusIpcPayload | null = null
  for (const row of args.hookRows) {
    if (!(row.terminalHandle && handles.has(row.terminalHandle)) && !paneKeys.has(row.paneKey)) {
      continue
    }
    if (
      !row.state ||
      typeof row.receivedAt !== 'number' ||
      (!row.paneSleep &&
        !options.ignoreStaleness &&
        now - (row.evidenceObservedAt ?? row.receivedAt) > AGENT_STATUS_STALE_AFTER_MS) ||
      !(isLiveObservation(row) || isHeldRestoredPermission(row, args))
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
  args: HookRowJoin & { ownsPrompt?: (row: AgentStatusIpcPayload) => boolean }
): {
  status: NonNullable<RuntimeTerminalAgentStatus['status']>
  updatedAt: number
  stateStartedAt: number
  /** When the main agent's own turn began; null while it rests, even if child work keeps the row working. */
  mainAgentWorkingStartedAt: number | null
  codexBrief?: { dispatchId: string; startedAt: number }
} | null {
  const row = selectFreshExplicitAgentStatusRow(args)
  if (!row) {
    return null
  }
  const stateStartedAt =
    typeof row.stateStartedAt === 'number' ? row.stateStartedAt : row.receivedAt
  const codexBrief = localCodexBrief(row, args.ownsPrompt)
  return {
    status: mapExplicitAgentStateToRuntimeTerminalStatus(row.state),
    updatedAt: row.receivedAt,
    stateStartedAt,
    ...(codexBrief ? { codexBrief } : {}),
    mainAgentWorkingStartedAt:
      mainAgentState(row) === 'working' ? (row.mainAgent?.stateStartedAt ?? stateStartedAt) : null
  }
}

function localCodexBrief(
  row: AgentStatusIpcPayload,
  ownsPrompt?: (row: AgentStatusIpcPayload) => boolean
) {
  if (
    !ownsPrompt ||
    row.agentType !== 'codex' ||
    row.connectionId !== null ||
    row.isReplay ||
    row.paneSleep ||
    row.structuredHost ||
    !row.turnStartedAt ||
    !row.prompt
  ) {
    return undefined
  }
  const dispatchId = getOrcaDispatchBriefPointerDispatchId(row.prompt)
  return dispatchId && ownsPrompt(row) ? { dispatchId, startedAt: row.turnStartedAt } : undefined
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
    stateStartedAt: match.stateStartedAt ?? match.receivedAt,
    ...pickHostTurnEnd(match),
    updatedAt: match.receivedAt,
    ...(match.providerSession ? { providerSession: match.providerSession } : {}),
    ...(match.orcaSessionId !== undefined ? { orcaSessionId: match.orcaSessionId } : {}),
    ...(match.programStatus ? { programStatus: match.programStatus } : {}),
    ...(match.evidenceObservedAt !== undefined
      ? { evidenceObservedAt: match.evidenceObservedAt }
      : {})
  }
}
