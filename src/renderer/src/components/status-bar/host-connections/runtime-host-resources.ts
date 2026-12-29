import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type {
  AppMemory,
  ChatAgentMemory,
  HostMemory,
  MemorySnapshot,
  SessionMemory,
  UsageValues,
  WorktreeMemory
} from '../../../../../shared/diagnostics/process-stats-types'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

export type RuntimeHostResourceResult =
  | { status: 'sampled'; snapshot: MemorySnapshot }
  // An unanswered server is unverifiable, not idle.
  | { status: 'unreachable' }
  | { status: 'update-required' }

export type RuntimeHostResourceCall = (environmentId: string) => Promise<unknown>

/** Null when the reply arrives after the asking view stopped wanting it, so it is never parsed. */
export async function readRuntimeHostResources(
  environmentId: string,
  call: RuntimeHostResourceCall,
  isWanted: () => boolean = () => true
): Promise<RuntimeHostResourceResult | null> {
  try {
    const reply = await call(environmentId)
    if (!isWanted()) {
      return null
    }
    const snapshot = parseRuntimeHostSnapshot(reply)
    return snapshot ? { status: 'sampled', snapshot } : { status: 'update-required' }
  } catch (error) {
    return isMethodMissing(error, HOSTS_BEFORE.v1_4_40)
      ? { status: 'update-required' }
      : { status: 'unreachable' }
  }
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseSystemPtys(value: unknown): MemorySnapshot['systemPtys'] {
  if (!isPlainRecord(value)) {
    return undefined
  }
  const { used, limit, tracked } = value
  const count = (n: unknown): n is number =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  return count(used) && count(limit) && limit > 0 && count(tracked)
    ? { used, limit, tracked }
    : undefined
}

function parseUsage(value: unknown): UsageValues | null {
  const cpu = isPlainRecord(value) ? finiteNumber(value.cpu) : null
  const memory = isPlainRecord(value) ? finiteNumber(value.memory) : null
  return cpu === null || memory === null ? null : { cpu, memory }
}

const NO_USAGE: UsageValues = { cpu: 0, memory: 0 }

function parseApp(value: unknown): AppMemory | null {
  const total = parseUsage(value)
  if (!isPlainRecord(value) || !total) {
    return null
  }
  return {
    ...total,
    main: parseUsage(value.main) ?? NO_USAGE,
    renderer: parseUsage(value.renderer) ?? NO_USAGE,
    other: parseUsage(value.other) ?? NO_USAGE,
    history: []
  }
}

/** One server's whole sample; teammates stay out since their terminals can't be ended from here. */
export function parseRuntimeHostSnapshot(value: unknown): MemorySnapshot | null {
  const app = isPlainRecord(value) ? parseApp(value.app) : null
  const totalMemory =
    isPlainRecord(value) && isPlainRecord(value.host) ? finiteNumber(value.host.totalMemory) : null
  const worktrees = app && totalMemory !== null ? parseSnapshotWorktrees(value) : null
  if (!isPlainRecord(value) || !worktrees || !app || totalMemory === null) {
    return null
  }
  const unattributed = finiteNumber(value.unattributedTerminalCount) ?? 0
  const systemPtys = parseSystemPtys(value.systemPtys)
  const agentProcesses = parseUsage(value.agentProcesses)
  const browserProcesses = parseUsage(value.browserProcesses)
  const totalPrivateMemory = finiteNumber(value.totalPrivateMemory)
  return {
    app,
    worktrees,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: totalMemory is validated above and is the only host field the popover reads.
    host: { ...(value.host as HostMemory), totalMemory },
    processMemoryMetric:
      value.processMemoryMetric === 'working-set' || value.processMemoryMetric === 'footprint'
        ? value.processMemoryMetric
        : 'rss',
    totalCpu: finiteNumber(value.totalCpu) ?? 0,
    totalMemory: finiteNumber(value.totalMemory) ?? 0,
    collectedAt: finiteNumber(value.collectedAt) ?? 0,
    ...(unattributed > 0 ? { unattributedTerminalCount: Math.floor(unattributed) } : {}),
    ...(systemPtys ? { systemPtys } : {}),
    ...(agentProcesses ? { agentProcesses } : {}),
    ...(browserProcesses ? { browserProcesses } : {}),
    ...(value.processCommitMetric === 'private-bytes' && totalPrivateMemory !== null
      ? { processCommitMetric: 'private-bytes' as const, totalPrivateMemory }
      : {})
  }
}

function parseChat(value: unknown): ChatAgentMemory[] {
  const usage = parseUsage(value)
  if (
    !isPlainRecord(value) ||
    !usage ||
    typeof value.agentSessionId !== 'string' ||
    typeof value.agent !== 'string'
  ) {
    return []
  }
  return [
    {
      ...usage,
      agentSessionId: value.agentSessionId,
      agent: value.agent,
      name: typeof value.name === 'string' ? value.name : null
    }
  ]
}

// Independently updated servers may send mixed shapes; keep valid rows and reject malformed data.
function parseSnapshotWorktrees(value: unknown): WorktreeMemory[] | null {
  if (!isPlainRecord(value) || !Array.isArray(value.worktrees)) {
    return null
  }
  const worktrees: WorktreeMemory[] = []
  for (const row of value.worktrees) {
    const cpu = isPlainRecord(row) ? finiteNumber(row.cpu) : null
    const memory = isPlainRecord(row) ? finiteNumber(row.memory) : null
    if (
      !isPlainRecord(row) ||
      typeof row.worktreeId !== 'string' ||
      typeof row.repoId !== 'string' ||
      cpu === null ||
      memory === null
    ) {
      continue
    }
    worktrees.push({
      worktreeId: row.worktreeId,
      worktreeName: typeof row.worktreeName === 'string' ? row.worktreeName : row.worktreeId,
      repoId: row.repoId,
      repoName: typeof row.repoName === 'string' ? row.repoName : row.repoId,
      cpu,
      memory,
      sessions: Array.isArray(row.sessions) ? row.sessions.flatMap(parseSessionMemory) : [],
      ...(Array.isArray(row.chats) && row.chats.length > 0
        ? { chats: row.chats.flatMap(parseChat) }
        : {}),
      history: Array.isArray(row.history)
        ? row.history.flatMap((sample) => finiteNumber(sample) ?? [])
        : []
    })
  }
  return worktrees
}

function parseSessionMemory(value: unknown): SessionMemory[] {
  if (!isPlainRecord(value) || typeof value.sessionId !== 'string') {
    return []
  }
  const cpu = finiteNumber(value.cpu)
  const memory = finiteNumber(value.memory)
  if (cpu === null || memory === null) {
    return []
  }
  return [
    {
      sessionId: value.sessionId,
      paneKey: typeof value.paneKey === 'string' ? value.paneKey : null,
      pid: finiteNumber(value.pid) ?? 0,
      cpu,
      memory
    }
  ]
}
