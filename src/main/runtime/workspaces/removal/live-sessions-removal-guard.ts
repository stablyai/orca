import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../shared/agent-session/identity/orca-session-address-prefix'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  WORKTREE_LIVE_SESSIONS_NEXT_STEPS,
  WorktreeLiveSessionsRemovalError,
  type LiveAgentSessionRefusalEntry,
  type LiveTerminalRefusalEntry
} from '../../../../shared/worktree/removal/live-sessions-removal-refusal'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import { worktreePtyOwnership } from '../../../providers/pty/worktree-ownership'
import {
  ptyFiledIn,
  type RuntimeLeafRecord,
  type RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import { settleBeforeDeadline } from './settle-before-deadline'
import { listStructuredSessionsForWorktree } from './structured-session-worktree-teardown'
import { worktreePtyBelongsToHost, type WorktreePtyHostFence } from './worktree-pty-host-fence'

export const LIVE_SESSIONS_CHECK_TIMEOUT_MS = 5_000

export type LiveSessionsRemovalGuardDeps = {
  ptysById: ReadonlyMap<string, RuntimePtyWorktreeRecord>
  getLeavesForPty: (ptyId: string) => readonly Pick<RuntimeLeafRecord, 'paneTitle' | 'title'>[]
  getHandles: (ptyId: string) => readonly string[]
  resolveHandlePtyId: (handle: string) => string | null
  localProvider: IPtyProvider | null
  listHostProcesses?: (
    hostId: ExecutionHostId,
    opts?: { deadlineMs?: number }
  ) => Promise<PtyProcessInfo[]>
}

export type LiveSessionsRemovalGuardOptions = {
  /** Only honored when replyBeforeCallerStop is active: exclude the caller's own terminal. */
  excludeCallerTerminalHandle?: string
  /** Only honored when replyBeforeCallerStop is active: exclude the caller's own chat session. */
  excludeCallerSessionAddress?: string
  timeoutMs?: number
}

/** Excludes only the caller's own terminal or session when replyBeforeCallerStop is active. */
export function callerExclusionForRemoval(
  beforeCallerStop: unknown,
  params: { callerTerminalHandle?: string; callerSessionAddress?: string }
): LiveSessionsRemovalGuardOptions {
  return beforeCallerStop
    ? {
        excludeCallerTerminalHandle: params.callerTerminalHandle,
        excludeCallerSessionAddress: params.callerSessionAddress
      }
    : {}
}

/** Builds the live-sessions precheck callback (and combined beforePtyStop) for non-force removals. */
export function buildLiveSessionsRemovalChecks(
  runtime: {
    assertNoLiveSessionsForRemoval: (
      worktreeId: string,
      hostId?: ExecutionHostId,
      options?: LiveSessionsRemovalGuardOptions
    ) => Promise<void>
  },
  worktreeId: string,
  hostId: ExecutionHostId | undefined,
  options: {
    force?: boolean
    refuseLiveSessions?: boolean
    beforePtyStop?: () => Promise<void>
    beforeCallerStop?: unknown
    callerTerminalHandle?: string
    callerSessionAddress?: string
  }
): {
  assertNoLiveSessions: (() => Promise<void>) | undefined
  beforePtyStop: (() => Promise<void>) | undefined
} {
  if (options.refuseLiveSessions !== true || options.force === true) {
    return { assertNoLiveSessions: undefined, beforePtyStop: options.beforePtyStop }
  }
  const exclusion = callerExclusionForRemoval(options.beforeCallerStop, options)
  const check = () => runtime.assertNoLiveSessionsForRemoval(worktreeId, hostId, exclusion)
  const existing = options.beforePtyStop
  const beforePtyStop = existing
    ? async () => {
        await existing()
        await check()
      }
    : check
  return { assertNoLiveSessions: check, beforePtyStop }
}

function terminalTitleFor(
  pty: RuntimePtyWorktreeRecord | undefined,
  leaves: readonly Pick<RuntimeLeafRecord, 'paneTitle' | 'title'>[]
): string | undefined {
  const fromPty =
    pty?.manualTitle?.trim() ||
    pty?.title?.trim() ||
    pty?.lastOscTitle?.trim() ||
    pty?.controllerTitle?.trim()
  if (fromPty) {
    return fromPty
  }
  for (const leaf of leaves) {
    const fromLeaf = leaf.paneTitle?.trim() || leaf.title?.trim()
    if (fromLeaf) {
      return fromLeaf
    }
  }
  return undefined
}

function sessionIdFromAddress(address: string | undefined): string | undefined {
  const trimmed = address?.trim()
  if (!trimmed) {
    return undefined
  }
  return trimmed.startsWith(ORCA_SESSION_ADDRESS_PREFIX)
    ? trimmed.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    : trimmed
}

function describeFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Refuses non-force CLI worktree removal when live terminals or live structured agent sessions
 * still belong to the target workspace on its execution host (#71855).
 */
export async function assertNoLiveSessionsForRemoval(
  worktreeId: string,
  hostId: ExecutionHostId | undefined,
  deps: LiveSessionsRemovalGuardDeps,
  options: LiveSessionsRemovalGuardOptions = {}
): Promise<void> {
  const parsedHost = parseExecutionHostId(hostId)
  const hostFence: WorktreePtyHostFence =
    parsedHost?.kind === 'runtime'
      ? { resolvedRuntimeEnvironmentId: parsedHost.environmentId }
      : parsedHost?.kind === 'ssh'
        ? { resolvedConnectionId: parsedHost.targetId }
        : { resolvedConnectionId: null }
  const isLocalHost = !parsedHost || parsedHost.kind === 'local'

  const callerHandle = options.excludeCallerTerminalHandle?.trim() || undefined
  const excludedPtyId = callerHandle ? deps.resolveHandlePtyId(callerHandle) : null
  const excludedSessionId = sessionIdFromAddress(options.excludeCallerSessionAddress)

  const isExcludedPty = (ptyId: string, handles: readonly string[]): boolean =>
    (excludedPtyId !== null && ptyId === excludedPtyId) ||
    (callerHandle !== undefined && handles.includes(callerHandle))

  const liveTerminalsByPtyId = new Map<string, LiveTerminalRefusalEntry>()

  const recordLivePty = (ptyId: string, pty?: RuntimePtyWorktreeRecord): void => {
    if (liveTerminalsByPtyId.has(ptyId)) {
      return
    }
    const handles = deps.getHandles(ptyId)
    if (isExcludedPty(ptyId, handles)) {
      return
    }
    const handle = handles[0]
    const title = terminalTitleFor(pty ?? deps.ptysById.get(ptyId), deps.getLeavesForPty(ptyId))
    liveTerminalsByPtyId.set(ptyId, {
      id: handle ?? ptyId,
      ...(handle ? { handle } : {}),
      ...(title ? { title } : {})
    })
  }

  for (const pty of deps.ptysById.values()) {
    if (
      !pty.connected ||
      pty.worktreeInferredFromCwd ||
      !ptyFiledIn(pty.worktreeId, worktreeId, 'every') ||
      !worktreePtyBelongsToHost(pty.ptyId, pty.connectionId, hostFence)
    ) {
      continue
    }
    recordLivePty(pty.ptyId, pty)
  }

  const timeoutMs = Math.max(1, options.timeoutMs ?? LIVE_SESSIONS_CHECK_TIMEOUT_MS)
  const deadline = Date.now() + timeoutMs
  let unverifiableReason: string | undefined

  if (isLocalHost) {
    if (!deps.localProvider) {
      unverifiableReason = 'PTY provider is unavailable'
    } else {
      let listError: unknown
      const sessions = await settleBeforeDeadline(
        async () => {
          try {
            return await deps.localProvider!.listProcesses({
              deadlineMs: deadline,
              worktreeId,
              includeUnrouted: true
            })
          } catch (error) {
            listError = error
            return null
          }
        },
        null,
        deadline
      )
      if (!sessions) {
        unverifiableReason =
          listError !== undefined ? describeFailure(listError) : 'the process list timed out'
      } else {
        for (const session of sessions.filter(worktreePtyOwnership(worktreeId))) {
          recordLivePty(session.id)
        }
      }
    }
  } else if (parsedHost && deps.listHostProcesses) {
    let listError: unknown
    const sessions = await settleBeforeDeadline(
      async () => {
        try {
          return await deps.listHostProcesses!(parsedHost.id, { deadlineMs: deadline })
        } catch (error) {
          listError = error
          return null
        }
      },
      null,
      deadline
    )
    if (!sessions) {
      unverifiableReason =
        listError !== undefined ? describeFailure(listError) : 'the remote process list timed out'
    } else {
      for (const session of sessions.filter(worktreePtyOwnership(worktreeId))) {
        recordLivePty(session.id)
      }
    }
  }

  const structuredLive = listStructuredSessionsForWorktree(worktreeId, hostFence).live.filter(
    (session) => excludedSessionId === undefined || session.sessionId !== excludedSessionId
  )
  const agentSessions: LiveAgentSessionRefusalEntry[] = structuredLive
    .map((session) => ({ agent: session.agent }))
    .sort((a, b) => a.agent.localeCompare(b.agent))

  const terminals = [...liveTerminalsByPtyId.values()].sort((a, b) =>
    (a.handle ?? a.id).localeCompare(b.handle ?? b.id)
  )

  if (terminals.length > 0 || agentSessions.length > 0) {
    throw new WorktreeLiveSessionsRemovalError({
      worktreeId,
      terminals,
      agentSessions,
      nextSteps: WORKTREE_LIVE_SESSIONS_NEXT_STEPS
    })
  }

  if (unverifiableReason) {
    throw new WorktreeLiveSessionsRemovalError({
      worktreeId,
      terminals: [],
      agentSessions: [],
      unverifiable: true,
      reason: unverifiableReason,
      nextSteps: WORKTREE_LIVE_SESSIONS_NEXT_STEPS
    })
  }
}
