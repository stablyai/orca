import type { IPty } from 'node-pty'
import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import { shouldInspectOuterWrapperForegroundProcess } from '../../../shared/agent-status/process/foreground-wrapper-agent'
import { ptyShellProcessId } from '../../windows/windows-pty-job'
import { createPtyForegroundResolver } from '../../daemon/pty-subprocess/spawn-file-foreground-process'
import {
  resolveAgentForegroundProcessWithAvailability,
  type AgentForegroundProcessResolution
} from './agent-process'
import type { AgentForegroundResolutionOptions } from './windows/agent-process'
import {
  judgeCachedAgentJobEvidence,
  reconcileWindowsAgentDecision,
  type WindowsCachedAgentJobVerdict
} from './windows/cached-agent-revalidation'
import { readWindowsConsoleAttachedProcessIds } from './windows/console-attached-processes'
import { conptySpawnStartedAtMs } from '../../windows/conpty-spawn-time'
import {
  isWindowsPtyJobReadable,
  readWindowsPtyJobProcessIdsAsync
} from './windows/pty-job-membership'

/** Execute fresh confirmation; owners retain cache publication and lifetime fences. */
export async function confirmFreshPtyForeground(args: {
  process: IPty
  fallbackProcess: string | null
  contextPaths: AgentForegroundResolutionOptions['contextPaths']
  decision: boolean
  anchor: { processName: string; pid: number | null } | null
  anchorAt?: number
}): Promise<{ resolution: AgentForegroundProcessResolution; processName: string | null }> {
  const proc = args.process
  const shellPid = ptyShellProcessId(proc) ?? proc.pid
  let jobProcessIds: ReadonlySet<number> | null | undefined
  let verdict: WindowsCachedAgentJobVerdict = 'unavailable'
  if (args.decision || process.platform === 'win32') {
    try {
      jobProcessIds = await readWindowsPtyJobProcessIdsAsync(proc)
    } catch {
      /* A failed job read cannot release a known anchor. */
      jobProcessIds = null
    }
  }
  if (args.decision) {
    verdict = judgeCachedAgentJobEvidence({
      jobProcessIds: jobProcessIds ?? null,
      jobSupported: isWindowsPtyJobReadable(),
      shellPid,
      anchorProcessId: args.anchor?.pid ?? null,
      identityAgeMs: Date.now() - (args.anchorAt ?? 0)
    })
  }
  let resolution: AgentForegroundProcessResolution
  try {
    const resolve = args.decision
      ? resolveAgentForegroundProcessWithAvailability
      : createPtyForegroundResolver(proc)
    resolution = await resolve(proc.pid, args.fallbackProcess, {
      contextPaths: args.contextPaths,
      fresh: true,
      ...(args.decision && args.anchor?.pid != null
        ? { anchorProcessId: args.anchor.pid, anchorProcessName: args.anchor.processName }
        : {}),
      ...(process.platform === 'win32'
        ? {
            forceProcessScan: true,
            jobProcessIds,
            readWindowsConsoleAttachedProcessIds,
            paneSpawnedAtMs: conptySpawnStartedAtMs(proc)
          }
        : {})
    })
  } catch {
    resolution = { available: false, processName: null }
  }
  return {
    resolution,
    processName: args.decision
      ? reconcileWindowsAgentDecision(resolution, verdict, args.anchor, shellPid)
      : resolution.available
        ? resolution.processName
        : null
  }
}

/** Known direct agent names need no POSIX scan; Windows decisions still require fresh evidence. */
export function shouldConfirmPtyForeground(fallback: string | null, decision: boolean): boolean {
  if (!fallback) {
    return decision
  }
  const recognized = recognizeAgentProcess(fallback)
  return (
    process.platform === 'win32' ||
    recognized === null ||
    shouldInspectOuterWrapperForegroundProcess(recognized)
  )
}
