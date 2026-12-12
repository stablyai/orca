import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { WorktreeMemory } from '../../../../../shared/diagnostics/process-stats-types'
import {
  parseMemorySnapshotUnattributedCount,
  parseMemorySnapshotWorktrees
} from '../../../../../shared/diagnostics/memory-snapshot-worktrees-parse'
import type { RuntimeHostResourceSample } from '../resources/workspace-attribution/resource-usage-merge-types'

export type RuntimeHostResourceResult =
  | { status: 'sampled'; worktrees: WorktreeMemory[]; unattributedTerminalCount?: number }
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
    const worktrees = parseMemorySnapshotWorktrees(reply)
    if (!worktrees) {
      return { status: 'update-required' }
    }
    const unattributedTerminalCount = parseMemorySnapshotUnattributedCount(reply)
    return unattributedTerminalCount > 0
      ? { status: 'sampled', worktrees, unattributedTerminalCount }
      : { status: 'sampled', worktrees }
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
          : {})
      })
    }
  }
  return samples
}

/** A paired server the panel cannot sample: shown as a host whose memory is unknown, not zero. */
export type RuntimeHostResourceNotice = {
  environmentId: string
  hostLabel: string
  status: 'unreachable' | 'update-required'
  reason: string
}

export function getRuntimeHostResourceNotices(
  results: Readonly<Record<string, RuntimeHostResourceResult>>,
  hostLabel: (environmentId: string) => string,
  t: Translate = translate
): RuntimeHostResourceNotice[] {
  return Object.entries(results).flatMap(([environmentId, result]): RuntimeHostResourceNotice[] => {
    if (result.status === 'unreachable') {
      const label = hostLabel(environmentId)
      return [
        {
          environmentId,
          hostLabel: label,
          status: 'unreachable',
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
          status: 'update-required',
          reason: t('resourceManager.host.needsUpdate', 'Per-workspace data needs an Orca update')
        }
      ]
    }
    return []
  })
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}
