import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type {
  HostPtyHealth,
  SessionMemory,
  WorktreeMemory
} from '../../../../../shared/diagnostics/process-stats-types'
import type { RuntimeHostResourceSample } from '../resources/workspace-attribution/resource-usage-merge-types'

export type RuntimeHostResourceResult =
  | {
      status: 'sampled'
      worktrees: WorktreeMemory[]
      unattributedTerminalCount?: number
      pty?: HostPtyHealth
    }
  // An unanswered server is unverifiable, not idle.
  | { status: 'unreachable' }
  | { status: 'update-required' }

export type RuntimeHostResourceCall = (environmentId: string) => Promise<unknown>

export type RuntimeHostResourceState = {
  key: string | null
  results: Readonly<Record<string, RuntimeHostResourceResult>>
}

/** The state after one host's answer; a repeated failure keeps the same state so nothing re-renders. */
export function withRuntimeHostResult(
  prev: RuntimeHostResourceState,
  key: string,
  environmentId: string,
  result: RuntimeHostResourceResult
): RuntimeHostResourceState {
  const results = prev.key === key ? prev.results : {}
  const before = results[environmentId]
  if (before && before.status !== 'sampled' && before.status === result.status) {
    return prev
  }
  return { key, results: { ...results, [environmentId]: result } }
}

/** Paired servers that host at least one of this client's projects or folder workspaces. */
export function collectRuntimeResourceEnvironmentIds(
  hostIds: Iterable<string | null | undefined>
): string[] {
  const environmentIds = new Set<string>()
  for (const hostId of hostIds) {
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind === 'runtime') {
      environmentIds.add(parsed.environmentId)
    }
  }
  return [...environmentIds].sort()
}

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
    const worktrees = parseSnapshotWorktrees(reply)
    if (!worktrees) {
      return { status: 'update-required' }
    }
    const unattributedTerminalCount = parseUnattributedTerminalCount(reply)
    const pty = parseHostPtyHealth(reply)
    return {
      status: 'sampled',
      worktrees,
      ...(unattributedTerminalCount > 0 ? { unattributedTerminalCount } : {}),
      ...(pty ? { pty } : {})
    }
  } catch (error) {
    return hasErrorCode(error, 'method_not_found')
      ? { status: 'update-required' }
      : { status: 'unreachable' }
  }
}

export function toRuntimeHostResourceSamples(
  results: Readonly<Record<string, RuntimeHostResourceResult>>,
  hostLabel: (environmentId: string) => string
): RuntimeHostResourceSample[] {
  const samples: RuntimeHostResourceSample[] = []
  for (const [environmentId, result] of Object.entries(results)) {
    if (result.status === 'sampled') {
      samples.push({
        hostId: toRuntimeExecutionHostId(environmentId),
        hostLabel: hostLabel(environmentId),
        worktrees: result.worktrees,
        ...(result.unattributedTerminalCount && result.unattributedTerminalCount > 0
          ? { unattributedTerminalCount: result.unattributedTerminalCount }
          : {}),
        ...(result.pty ? { pty: result.pty } : {})
      })
    }
  }
  return samples
}

/** A paired server the panel cannot sample: shown as a row whose memory is unknown, not zero. */
export type RuntimeHostResourceNotice = { environmentId: string; hostLabel: string; reason: string }

export function getRuntimeHostResourceNotices(
  results: Readonly<Record<string, RuntimeHostResourceResult>>,
  hostLabel: (environmentId: string) => string,
  t: Translate = translate
): RuntimeHostResourceNotice[] {
  return Object.entries(results).flatMap(([environmentId, result]) => {
    if (result.status === 'unreachable') {
      const label = hostLabel(environmentId)
      return [
        {
          environmentId,
          hostLabel: label,
          reason: t(
            'auto.components.status.bar.ResourceUsageStatusSegment.8a0472ab54',
            "Couldn't reach {{value0}}; its resources are unknown.",
            { value0: label }
          )
        }
      ]
    }
    if (result.status === 'update-required') {
      const label = hostLabel(environmentId)
      return [
        {
          environmentId,
          hostLabel: label,
          reason: t(
            'auto.components.status.bar.ResourceUsageStatusSegment.1ea066b73f',
            'Update {{value0}} to see its resources.',
            { value0: label }
          )
        }
      ]
    }
    return []
  })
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

function parseUnattributedTerminalCount(value: unknown): number {
  if (!isRecord(value)) {
    return 0
  }
  const count = finiteNumber(value.unattributedTerminalCount)
  return count !== null && count > 0 ? Math.floor(count) : 0
}

// Older servers omit host.pty; malformed sides read as unknown, never as measured slots.
function parseHostPtyHealth(value: unknown): HostPtyHealth | undefined {
  if (!isRecord(value) || !isRecord(value.host) || !isRecord(value.host.pty)) {
    return undefined
  }
  const pty = value.host.pty
  const owned = finiteNumber(pty.orcaOwned)
  if (owned === null || owned < 0) {
    return undefined
  }
  const limit = finiteNumber(pty.limit)
  const used = finiteNumber(pty.used)
  return {
    limit: limit !== null && limit > 0 ? Math.floor(limit) : null,
    used: used !== null && used >= 0 ? Math.floor(used) : null,
    orcaOwned: Math.floor(owned)
  }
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
