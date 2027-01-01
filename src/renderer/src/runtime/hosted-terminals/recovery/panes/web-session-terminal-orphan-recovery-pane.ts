import { isRefusedByHost } from '#shared/older-versions/hosts-before'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeTerminalResolvePane } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { runInTerminalRecoveryRpcLane } from '../scheduling/web-session-terminal-orphan-recovery-rpc-lane'
import {
  cacheStablePaneResolutionFailure,
  clearSurfaceInventoryAbsence,
  confirmSurfaceInventoryAbsence,
  hasFirstSurfaceInventoryAbsence,
  readStablePaneResolutionFailure
} from '../evidence/web-session-terminal-orphan-recovery-cache'
import { latestTerminalRetirementProof } from '../surfaces/web-session-terminal-orphan-recovery-surface-index'
import { hostSnapshotAffirmsWorktreeContents } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import type {
  RecoverySurface,
  UnresolvedRecoverySurface
} from '../surfaces/web-session-terminal-orphan-recovery-surface'
import {
  classifyHostClosedTabSupport,
  hasHostIssuedPaneHandle,
  isAlreadyAppliedSameFrame,
  isApprovedSameFrameRecheck,
  noteHostIssuedPaneHandle
} from './web-session-unbound-absence-recheck'
import { isRecord } from '#shared/validation/record'

type RuntimeCall = (args: {
  selector: string
  method: string
  params: unknown
  timeoutMs: number
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId?: string
}) => Promise<RuntimeRpcResponse<unknown>>

type PaneResolution = {
  resolved: RecoverySurface[]
  unresolved: UnresolvedRecoverySurface[]
  firstNotFoundAbsences: UnresolvedRecoverySurface[]
  delayedRecheckRuntimeId: string | null
}

/** `absent-*`: the host has no attachable terminal for the pane; `owned`: it has one, just not attachable yet. */
type PaneOutcome = RecoverySurface | 'absent-not-found' | 'absent-disconnected' | 'owned' | null

type ResolvedPaneResponse =
  | { kind: 'connected'; terminal: RuntimeTerminalResolvePane }
  | { kind: 'disconnected'; terminal: RuntimeTerminalResolvePane }
  | { kind: 'invalid' }

const MAX_PANE_RESOLVES = 64

function readResolvedPane(value: unknown): ResolvedPaneResponse {
  if (!isRecord(value) || !isRecord(value.terminal)) {
    return { kind: 'invalid' }
  }
  const terminal = value.terminal
  if (
    typeof terminal.handle !== 'string' ||
    terminal.handle.length === 0 ||
    typeof terminal.tabId !== 'string' ||
    typeof terminal.leafId !== 'string' ||
    (terminal.ptyId !== null &&
      (typeof terminal.ptyId !== 'string' || terminal.ptyId.length === 0)) ||
    typeof terminal.connected !== 'boolean' ||
    typeof terminal.worktreeId !== 'string'
  ) {
    return { kind: 'invalid' }
  }
  const parsed: RuntimeTerminalResolvePane = {
    handle: terminal.handle,
    tabId: terminal.tabId,
    leafId: terminal.leafId,
    ptyId: terminal.ptyId,
    connected: terminal.connected,
    worktreeId: terminal.worktreeId
  }
  return {
    kind: terminal.connected ? 'connected' : 'disconnected',
    terminal: parsed
  }
}

function matchesSurface(
  terminal: RuntimeTerminalResolvePane,
  surface: UnresolvedRecoverySurface,
  worktreeId: string
): boolean {
  return (
    terminal.tabId === surface.tabId &&
    terminal.leafId === surface.leafId &&
    terminal.worktreeId === worktreeId &&
    (!surface.expectedPtyId || terminal.ptyId === surface.expectedPtyId)
  )
}

function resolvedSurface(
  surface: UnresolvedRecoverySurface,
  terminal: RuntimeTerminalResolvePane
): RecoverySurface {
  return { ...surface, handle: terminal.handle }
}

async function resolveOne(args: {
  surface: UnresolvedRecoverySurface
  snapshot: RuntimeMobileSessionTabsResult
  environmentId: string
  call: RuntimeCall
  expectedEnvironmentPairingRevision?: number
  expectedRuntimeId?: string
  hostAppliesClosedTabRule: boolean
  isCurrent: () => boolean
}): Promise<PaneOutcome> {
  const {
    surface,
    snapshot,
    environmentId,
    call,
    expectedEnvironmentPairingRevision,
    expectedRuntimeId,
    hostAppliesClosedTabRule,
    isCurrent
  } = args
  if (!isCurrent()) {
    return null
  }
  const cacheFailure = (): void => {
    if (isCurrent()) {
      cacheStablePaneResolutionFailure({
        environmentId,
        snapshot,
        surface,
        expectedEnvironmentPairingRevision,
        expectedRuntimeId
      })
    }
  }
  if (
    readStablePaneResolutionFailure({
      environmentId,
      snapshot,
      surface,
      expectedEnvironmentPairingRevision,
      expectedRuntimeId
    })
  ) {
    return null
  }
  let paneKey: string
  try {
    paneKey = makePaneKey(surface.tabId, surface.leafId)
  } catch {
    // Legacy/corrupt layouts cannot be safely addressed; keep the surface pending.
    cacheFailure()
    return null
  }
  try {
    const response = await runInTerminalRecoveryRpcLane(isCurrent, () =>
      call({
        selector: environmentId,
        method: 'terminal.resolvePane',
        params: {
          paneKey,
          worktreeId: snapshot.worktree
        },
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision,
        ...(expectedRuntimeId ? { expectedEnvironmentRuntimeId: expectedRuntimeId } : {})
      })
    )
    const responseRuntimeId =
      typeof response?._meta?.runtimeId === 'string' ? response._meta.runtimeId.trim() : ''
    if (expectedRuntimeId && responseRuntimeId && responseRuntimeId !== expectedRuntimeId) {
      return null
    }
    if (!response?.ok) {
      // The host also answers this for a live leaf between PTYs, so it is an absence only when the
      // frame omits the pane too; a pending row means the host still owns it.
      if (response?.error.code === 'terminal_not_found' && surface.incoming === undefined) {
        return 'absent-not-found'
      }
      if (response && isRefusedByHost(response.error)) {
        cacheFailure()
      }
      return null
    }
    const resolution = readResolvedPane(response.result)
    if (resolution.kind === 'invalid') {
      cacheFailure()
      return null
    }
    const { terminal } = resolution
    const matched = matchesSurface(terminal, surface, snapshot.worktree)
    if (matched) {
      noteHostIssuedPaneHandle(
        environmentId,
        snapshot.worktree,
        surface.surfaceKey,
        expectedEnvironmentPairingRevision,
        expectedRuntimeId
      )
    }
    if (resolution.kind === 'disconnected') {
      // v1.4.257+ (#40692) answers terminal_not_found for closed tabs, so disconnected means the host
      // still owns an open tab whose process exited; older hosts keep answering disconnected.
      if (hostAppliesClosedTabRule || surface.incoming !== undefined) {
        return 'owned'
      }
      return 'absent-disconnected'
    }
    if (!matched) {
      return 'owned'
    }
    return resolvedSurface(surface, terminal)
  } catch {
    return null
  }
}

/** Unbound panes have no handle to list, so they are retired by pane: the host's close record for
 * the pane, or the same two consecutive authoritative absences that retire listed handles. Any
 * sign the host still owns the pane restarts the count. Retired panes are in neither result list. */
export async function resolvePersistedTerminalSurfaces(args: {
  surfaces: readonly UnresolvedRecoverySurface[]
  snapshot: RuntimeMobileSessionTabsResult
  environmentId: string
  call: RuntimeCall
  expectedEnvironmentPairingRevision?: number
  expectedRuntimeId?: string
  isCurrent: () => boolean
}): Promise<PaneResolution | null> {
  const { snapshot, isCurrent } = args
  const surfaces = args.surfaces.filter(
    (surface) =>
      surface.incoming !== undefined || latestTerminalRetirementProof(snapshot, surface) === null
  )
  if (surfaces.length === 0) {
    return {
      resolved: [],
      unresolved: [],
      firstNotFoundAbsences: [],
      delayedRecheckRuntimeId: null
    }
  }
  if (surfaces.length > MAX_PANE_RESOLVES) {
    return {
      resolved: [],
      unresolved: [...surfaces],
      firstNotFoundAbsences: [],
      delayedRecheckRuntimeId: null
    }
  }
  const support = classifyHostClosedTabSupport(
    args.environmentId,
    args.expectedEnvironmentPairingRevision,
    args.expectedRuntimeId
  )
  const delayedRecheckRuntimeId = hostSnapshotAffirmsWorktreeContents(snapshot)
    ? support.delayedRecheckRuntimeId
    : null
  const effectiveRuntimeId = args.expectedRuntimeId ?? support.verifiedRuntimeId ?? undefined
  const sameAppliedFrame =
    support.appliesClosedTabRule &&
    isAlreadyAppliedSameFrame(
      args.environmentId,
      snapshot.worktree,
      snapshot.publicationEpoch,
      snapshot.snapshotVersion
    )
  const outcomes = await Promise.all(
    surfaces.map(async (surface) => ({
      surface,
      resolved: await resolveOne({
        ...args,
        surface,
        expectedRuntimeId: effectiveRuntimeId,
        hostAppliesClosedTabRule: support.appliesClosedTabRule
      })
    }))
  )
  if (!isCurrent()) {
    return null
  }
  const resolved: RecoverySurface[] = []
  const unresolved: UnresolvedRecoverySurface[] = []
  const firstNotFoundAbsences: UnresolvedRecoverySurface[] = []
  for (const { surface, resolved: outcome } of outcomes) {
    const approvedSameFrame = isApprovedSameFrameRecheck(
      args.environmentId,
      effectiveRuntimeId,
      snapshot.worktree,
      snapshot.publicationEpoch,
      snapshot.snapshotVersion,
      surface.surfaceKey
    )
    const allowSameFrameConfirmation = !support.appliesClosedTabRule || approvedSameFrame
    const skipUnapprovedSameFrame = sameAppliedFrame && !approvedSameFrame
    const evidence = {
      ...args,
      surface,
      expectedRuntimeId: effectiveRuntimeId,
      allowSameFrameConfirmation
    }
    const unissuedOnClosedTabHost =
      outcome === 'absent-not-found' &&
      support.appliesClosedTabRule &&
      (!effectiveRuntimeId ||
        !hasHostIssuedPaneHandle(
          args.environmentId,
          effectiveRuntimeId,
          snapshot.worktree,
          surface.surfaceKey
        ))
    if (outcome !== 'absent-not-found' && outcome !== 'absent-disconnected') {
      if (outcome !== null || surface.incoming !== undefined) {
        clearSurfaceInventoryAbsence(evidence)
      }
      if (outcome !== null && outcome !== 'owned') {
        resolved.push(outcome)
      } else {
        unresolved.push(surface)
      }
    } else if (
      // A frame the host did not publish affirms nothing, so it is never an absence.
      !hostSnapshotAffirmsWorktreeContents(snapshot) ||
      unissuedOnClosedTabHost ||
      skipUnapprovedSameFrame ||
      !confirmSurfaceInventoryAbsence(evidence)
    ) {
      unresolved.push(surface)
      if (
        !unissuedOnClosedTabHost &&
        outcome === 'absent-not-found' &&
        delayedRecheckRuntimeId !== null &&
        hasHostIssuedPaneHandle(
          args.environmentId,
          delayedRecheckRuntimeId,
          snapshot.worktree,
          surface.surfaceKey
        ) &&
        (!skipUnapprovedSameFrame || hasFirstSurfaceInventoryAbsence(evidence))
      ) {
        firstNotFoundAbsences.push(surface)
      }
    } else {
      clearSurfaceInventoryAbsence(evidence)
    }
  }
  return { resolved, unresolved, firstNotFoundAbsences, delayedRecheckRuntimeId }
}
