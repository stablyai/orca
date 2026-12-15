import type {
  AppMemory,
  ChatAgentMemory,
  HostMemory,
  MemorySnapshot,
  SessionMemory,
  UsageValues,
  WorktreeMemory
} from '../../../../../shared/diagnostics/process-stats-types'

export type RuntimeHostResourceResult =
  /** agentProcesses is absent when the server predates sending agents, so its Agents value is unknown. */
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
    return hasErrorCode(error, 'method_not_found')
      ? { status: 'update-required' }
      : { status: 'unreachable' }
  }
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parseUsage(value: unknown): UsageValues | null {
  const cpu = isRecord(value) ? finiteNumber(value.cpu) : null
  const memory = isRecord(value) ? finiteNumber(value.memory) : null
  return cpu === null || memory === null ? null : { cpu, memory }
}

const NO_USAGE: UsageValues = { cpu: 0, memory: 0 }

function parseApp(value: unknown): AppMemory | null {
  const total = parseUsage(value)
  if (!isRecord(value) || !total) {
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
  const app = isRecord(value) ? parseApp(value.app) : null
  const totalMemory =
    isRecord(value) && isRecord(value.host) ? finiteNumber(value.host.totalMemory) : null
  // Cheap checks first, so a server that needs an update never has its rows walked.
  const worktrees = app && totalMemory !== null ? parseSnapshotWorktrees(value) : null
  if (!isRecord(value) || !worktrees || !app || totalMemory === null) {
    return null
  }
  const unattributed = finiteNumber(value.unattributedTerminalCount) ?? 0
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
    ...(agentProcesses ? { agentProcesses } : {}),
    ...(browserProcesses ? { browserProcesses } : {}),
    // Windows servers' commit charge; absent means unknown, so both travel together.
    ...(value.processCommitMetric === 'private-bytes' && totalPrivateMemory !== null
      ? { processCommitMetric: 'private-bytes' as const, totalPrivateMemory }
      : {})
  }
}

function parseChat(value: unknown): ChatAgentMemory[] {
  const usage = parseUsage(value)
  if (
    !isRecord(value) ||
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
  if (!isRecord(value) || !Array.isArray(value.worktrees)) {
    return null
  }
  const worktrees: WorktreeMemory[] = []
  for (const row of value.worktrees) {
    const cpu = isRecord(row) ? finiteNumber(row.cpu) : null
    const memory = isRecord(row) ? finiteNumber(row.memory) : null
    if (
      !isRecord(row) ||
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
  if (!isRecord(value) || typeof value.sessionId !== 'string') {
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
