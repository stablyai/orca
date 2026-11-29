import type { Bot } from '../../shared/bot-types'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { getFreshShellForegroundSnapshot } from '../../shared/process-observation/tables/process-table-snapshot-reader'
import { coalescedReading } from '../codex/app-server/shared-servers/codex-shared-host-process-reading'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { queryWindowsProcessLinksFresh } from '../providers/foreground/windows/process-rows'
import {
  PROCESS_START_TIME_TOLERANCE_MS,
  readProcessStartTimesMs
} from '../runtime/agent-session/ownership/agent-session-process-identity-probe'

export type McpProcessParentRow = {
  pid: number
  ppid: number
  creationTimeMs?: number
}

type PidSessionEntry = {
  record: AgentSessionRecord
  liveInProcess: boolean
  startTimeMs: number | null
}

const MAX_ANCESTRY_HOPS = 64
const liveSessionByPid = new Map<number, string>()

export function noteStructuredSessionChildPid(pid: number, sessionId: string): void {
  if (Number.isSafeInteger(pid) && pid > 0) {
    liveSessionByPid.set(pid, sessionId)
  }
}

export function clearStructuredSessionChildPid(pid: number, sessionId: string): void {
  if (liveSessionByPid.get(pid) === sessionId) {
    liveSessionByPid.delete(pid)
  }
}

function walkAncestorChain(
  callerPid: number,
  rowByPid: ReadonlyMap<number, { pid: number; ppid: number }>
): number[] {
  const chain: number[] = []
  const visited = new Set<number>()
  let current: number | undefined = callerPid
  for (let hop = 0; hop < MAX_ANCESTRY_HOPS && current !== undefined && current > 1; hop += 1) {
    if (visited.has(current)) {
      break
    }
    visited.add(current)
    chain.push(current)
    const row = rowByPid.get(current)
    if (!row || row.ppid <= 1) {
      break
    }
    current = row.ppid
  }
  return chain
}

const readWindowsParents = coalescedReading(async () => {
  const rows = await queryWindowsProcessLinksFresh()
  return rows.map((row) => ({
    pid: row.pid,
    ppid: row.ppid,
    ...(typeof row.creationTimeMs === 'number' ? { creationTimeMs: row.creationTimeMs } : {})
  }))
})

async function defaultReadProcessParents(
  callerPid: number,
  candidatePids: readonly number[]
): Promise<readonly McpProcessParentRow[] | null> {
  try {
    if (process.platform === 'win32') {
      return await readWindowsParents()
    }
    const baseRows = await getFreshShellForegroundSnapshot()
    const baseByPid = new Map(baseRows.map((row) => [row.pid, row]))
    const chainPids = walkAncestorChain(callerPid, baseByPid)
    const startTimes = await readProcessStartTimesMs([...chainPids, ...candidatePids])
    return baseRows.map((row) => {
      const started = startTimes.get(row.pid)
      return {
        pid: row.pid,
        ppid: row.ppid,
        ...(typeof started === 'number' ? { creationTimeMs: started } : {})
      }
    })
  } catch {
    return null
  }
}

function isBotSessionRecord(
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[],
  record: Pick<AgentSessionRecord, 'botId' | 'location'>
): boolean {
  return (
    record.botId !== undefined || botOfHomeWorkspace(bots, record.location.workspaceId) !== null
  )
}

export type BareEnvMcpCallerResolution =
  | { kind: 'verified-normal' }
  | { kind: 'verified-bot'; record: AgentSessionRecord }
  | { kind: 'unverified' }

/** Verifies bare-env `orca mcp connect` callers across all providers: verified normal, verified bot, or unverified (refused). */
export async function resolveBareEnvMcpCaller(input: {
  agent?: string
  workspaceId: string | null
  callerPid?: number
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[]
  records?: readonly AgentSessionRecord[]
  verifiedNormalRootPids?: readonly number[]
  readProcessParents?: () => Promise<readonly McpProcessParentRow[] | null>
}): Promise<BareEnvMcpCallerResolution> {
  const host = getStructuredAgentSessionHost()
  if (input.records === undefined && !host) {
    return { kind: 'unverified' }
  }
  const allRecords = input.records ?? host?.deps.store.listRecords() ?? []
  const anyBotRecord = allRecords.some((record) => isBotSessionRecord(input.bots, record))
  if (!anyBotRecord && botOfHomeWorkspace(input.bots, input.workspaceId) === null) {
    return { kind: 'verified-normal' }
  }

  const activeRecords = allRecords.filter(
    (record) => record.lease.claimStatus === 'live' || record.lease.claimStatus === 'reserved'
  )
  const bySessionId = new Map(activeRecords.map((record) => [record.sessionId, record]))
  const entriesByPid = new Map<number, PidSessionEntry[]>()
  const addPidEntry = (pid: number, entry: PidSessionEntry) => {
    const list = entriesByPid.get(pid) ?? []
    list.push(entry)
    entriesByPid.set(pid, list)
  }
  for (const record of activeRecords) {
    const owner = record.lease.ownerProcess
    if (owner && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
      addPidEntry(owner.pid, {
        record,
        liveInProcess: false,
        startTimeMs: owner.processStartTimeMs
      })
    }
  }
  for (const [pid, sessionId] of liveSessionByPid) {
    const record = bySessionId.get(sessionId)
    if (record) {
      addPidEntry(pid, {
        record,
        liveInProcess: true,
        startTimeMs: record.lease.ownerProcess?.processStartTimeMs ?? null
      })
    }
  }
  const normalPtyRoots = new Set(
    (input.verifiedNormalRootPids ?? []).filter((pid) => Number.isSafeInteger(pid) && pid > 1)
  )

  const { callerPid } = input
  if (callerPid === undefined || !Number.isSafeInteger(callerPid) || callerPid <= 1) {
    return { kind: 'unverified' }
  }
  const directLive = (entriesByPid.get(callerPid) ?? []).filter((entry) => entry.liveInProcess)
  if (directLive.length > 0) {
    const botEntry = directLive.find((entry) => isBotSessionRecord(input.bots, entry.record))
    return botEntry
      ? { kind: 'verified-bot', record: botEntry.record }
      : { kind: 'verified-normal' }
  }
  const rows = await (input.readProcessParents
    ? input.readProcessParents()
    : defaultReadProcessParents(callerPid, [...entriesByPid.keys(), ...normalPtyRoots]))
  if (!rows) {
    return { kind: 'unverified' }
  }
  const rowByPid = new Map(rows.map((row) => [row.pid, row]))
  const matchesEntryStart = (
    pid: number,
    startTimeMs: number | null,
    liveInProcess: boolean
  ): boolean => {
    const row = rowByPid.get(pid)
    if (liveInProcess) {
      return (
        startTimeMs === null ||
        row?.creationTimeMs === undefined ||
        Math.abs(row.creationTimeMs - startTimeMs) <= PROCESS_START_TIME_TOLERANCE_MS
      )
    }
    return (
      startTimeMs !== null &&
      row?.creationTimeMs !== undefined &&
      Math.abs(row.creationTimeMs - startTimeMs) <= PROCESS_START_TIME_TOLERANCE_MS
    )
  }

  const visited = new Set<number>()
  let currentPid: number | undefined = callerPid
  for (
    let hop = 0;
    hop < MAX_ANCESTRY_HOPS && currentPid !== undefined && currentPid > 1;
    hop += 1
  ) {
    if (visited.has(currentPid)) {
      break
    }
    visited.add(currentPid)
    const entries = entriesByPid.get(currentPid) ?? []
    const verified = entries.filter((entry) =>
      matchesEntryStart(currentPid!, entry.startTimeMs, entry.liveInProcess)
    )
    if (verified.length > 0) {
      const botEntry = verified.find((entry) => isBotSessionRecord(input.bots, entry.record))
      return botEntry
        ? { kind: 'verified-bot', record: botEntry.record }
        : { kind: 'verified-normal' }
    }
    const botEntries = entries.filter((entry) => isBotSessionRecord(input.bots, entry.record))
    if (botEntries.length > 0) {
      const row = rowByPid.get(currentPid)
      const disprovedByStartTime =
        row?.creationTimeMs !== undefined &&
        botEntries.every(
          (entry) =>
            entry.startTimeMs !== null &&
            Math.abs(row.creationTimeMs! - entry.startTimeMs) > PROCESS_START_TIME_TOLERANCE_MS
        )
      if (!disprovedByStartTime) {
        return { kind: 'unverified' }
      }
    }
    if (entries.length === 0 && normalPtyRoots.has(currentPid) && rowByPid.has(currentPid)) {
      return { kind: 'verified-normal' }
    }
    const currentRow = rowByPid.get(currentPid)
    if (!currentRow || currentRow.ppid <= 1) {
      break
    }
    const parentRow = rowByPid.get(currentRow.ppid)
    if (
      parentRow?.creationTimeMs !== undefined &&
      currentRow.creationTimeMs !== undefined &&
      currentRow.creationTimeMs < parentRow.creationTimeMs - PROCESS_START_TIME_TOLERANCE_MS
    ) {
      break
    }
    currentPid = currentRow.ppid
  }
  return { kind: 'unverified' }
}
