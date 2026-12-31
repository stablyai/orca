import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { isFreshNonDoneAgentStatus } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentProcessVerdict } from '#shared/agent-status/process/agent-process-presence'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { isLocalHookConnectionId } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'

export type AgentSwitchRow = Pick<
  AgentStatusIpcPayload,
  | 'paneKey'
  | 'tabId'
  | 'terminalHandle'
  | 'worktreeId'
  | 'connectionId'
  | 'state'
  | 'workingMode'
  | 'agentType'
  | 'receivedAt'
  | 'evidenceObservedAt'
  | 'restoredUnconfirmed'
  | 'providerSessionOnly'
  | 'structuredHost'
>

type TerminalRef = Pick<AgentSwitchRow, 'paneKey' | 'tabId' | 'terminalHandle'>

type BlockerArgs = {
  checkoutPath: string
  readRows: () => readonly AgentSwitchRow[]
  /** The rows the host holds for one pane right now, read by key. */
  readPaneRows: (paneKey: string) => readonly AgentSwitchRow[]
  pathOfWorktree: (worktreeId: string) => string | undefined
  /** The folder a chat keeps running in after its tab moved to another workspace. */
  pinnedChatFolder: (paneKey: string) => string | undefined
  /** Built once per switch from this checkout's candidates: is a terminal row's terminal still live? */
  buildTerminalLiveness: (candidates: readonly AgentSwitchRow[]) => (row: TerminalRef) => boolean
  probeProcess: (paneKey: string) => Promise<AgentProcessVerdict | null>
  placements: (paneKeys: ReadonlySet<string>) => (row: AgentSwitchRow) => string | undefined
  currentAgent: (paneKey: string) => AgentSwitchRow | undefined
  now?: () => number
}

function isBusyLocal(row: AgentSwitchRow): boolean {
  if (row.state === 'done' || row.restoredUnconfirmed === true || row.providerSessionOnly) {
    return false
  }
  // Relayed rows describe another machine's checkout, even when the path text matches.
  return isLocalHookConnectionId(row.connectionId)
}

function isBusyInCheckout(row: AgentSwitchRow, args: BlockerArgs): boolean {
  if (!isBusyLocal(row)) {
    return false
  }
  const inCheckout = (path: string | undefined): boolean =>
    path !== undefined && isPathInsideOrEqual(args.checkoutPath, path)
  return (
    inCheckout(row.worktreeId ? args.pathOfWorktree(row.worktreeId) : undefined) ||
    (row.structuredHost !== undefined && inCheckout(args.pinnedChatFolder(row.paneKey)))
  )
}

function isRecent(row: AgentSwitchRow, now: number): boolean {
  return isFreshNonDoneAgentStatus(
    {
      state: row.state,
      updatedAt: row.receivedAt,
      evidenceObservedAt: row.evidenceObservedAt,
      restoredUnconfirmed: row.restoredUnconfirmed,
      ...(row.structuredHost === 'owned' ? { structuredHostOwned: true as const } : {})
    },
    now
  )
}

function blockerMessage(row: AgentSwitchRow, onlyProcessIsLive: boolean): string {
  const agent = formatAgentTypeLabel(row.agentType)
  if (onlyProcessIsLive) {
    return `Exit ${agent} before switching branches.`
  }
  if (row.workingMode === 'monitoring') {
    return `Stop or wait for ${agent}'s background task before switching branches.`
  }
  if (row.state !== 'working') {
    return `Answer or dismiss ${agent} before switching branches.`
  }
  return `Wait for ${agent} to finish before switching branches.`
}

/**
 * Switching files under a busy agent breaks its work. A busy row blocks while its evidence is
 * recent, or while Orca verifies that exact agent process is still running (a long silent tool).
 * A verified exit, or a newer row that is no longer busy here, releases it. Only this checkout's
 * rows reach literal liveness, probes and the keyed re-read.
 */
export async function findAgentSwitchBlocker(args: BlockerArgs): Promise<string | null> {
  const now = args.now ?? Date.now
  const rows = args.readRows()
  const candidates = rows.filter((row) => isBusyInCheckout(row, args))
  if (candidates.length === 0) {
    return placedBlocker(rows, args, now)
  }
  const isLive = args.buildTerminalLiveness(candidates)
  // Like the sidebar: a closed terminal's row no longer describes a running agent.
  const admitted = (row: AgentSwitchRow): boolean =>
    isBusyInCheckout(row, args) &&
    (row.structuredHost !== undefined || row.tabId === undefined || isLive(row))
  const probed = candidates.filter(admitted)
  const verdicts = await Promise.all(
    probed.map((row) => args.probeProcess(row.paneKey).catch(() => null))
  )
  const checked = new Set<string>()
  // The probes are async; only each pane's current row decides, judged again in full.
  for (const [index, row] of probed.entries()) {
    const verdict = verdicts[index]
    const latest = args.readPaneRows(row.paneKey).find(admitted)
    if (!latest) {
      continue
    }
    checked.add(row.paneKey)
    if (verdict === 'exited') {
      continue
    }
    const recent = isRecent(latest, now())
    if (recent || verdict === 'live') {
      return blockerMessage(latest, !recent)
    }
  }
  const unchecked = rows.filter((row) => !checked.has(row.paneKey))
  return placedBlocker(unchecked, args, now)
}

// A hook can still name the workspace the terminal left. Only add refusals after literal admission.
async function placedBlocker(
  rows: readonly AgentSwitchRow[],
  args: BlockerArgs,
  now: () => number
): Promise<string | null> {
  const pending = new Map<string, AgentSwitchRow>()
  for (const row of rows) {
    if (!row.structuredHost && isBusyLocal(row)) {
      pending.set(row.paneKey, row)
    }
  }
  if (!pending.size) {
    return null
  }
  const locate = args.placements(new Set(pending.keys()))
  const candidates: { row: AgentSwitchRow; occupant: string }[] = []
  for (const row of pending.values()) {
    const occupant = locate(row)
    if (occupant) {
      candidates.push({ row, occupant })
    }
  }
  // Match the four shared continuation read slots.
  const batchSize = 4
  for (let start = 0; start < candidates.length; start += batchSize) {
    const batch = candidates.slice(start, start + batchSize)
    const verdicts = await Promise.all(
      batch.map(({ row }) => args.probeProcess(row.paneKey).catch(() => null))
    )
    let current: ReturnType<BlockerArgs['placements']> | undefined
    for (const [index, { row, occupant }] of batch.entries()) {
      const verdict = verdicts[index]
      if (verdict === 'exited') {
        continue
      }
      const latest = args.currentAgent(row.paneKey)
      if (
        !latest ||
        latest.structuredHost ||
        latest.paneKey !== row.paneKey ||
        latest.agentType !== row.agentType ||
        latest.connectionId !== row.connectionId ||
        !isBusyLocal(latest)
      ) {
        continue
      }
      const recent = isRecent(latest, now())
      if (!recent && verdict !== 'live') {
        continue
      }
      current ??= args.placements(new Set(batch.map(({ row }) => row.paneKey)))
      if (current(latest) === occupant) {
        return blockerMessage(latest, !recent)
      }
    }
  }
  return null
}
