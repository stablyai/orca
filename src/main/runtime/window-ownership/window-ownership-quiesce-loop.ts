import {
  appendMainHeldPtyInput,
  type MainHeldPtyInputSegment
} from '../../ipc/pty/delivery/pty-window-holder-bridge'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { OwnershipMoveFailedRetry } from '../../../shared/window-ownership/window-ownership-contracts'
import type { WorkspaceOwnerChange } from '../../../shared/window-ownership/window-owner-resolution'
import {
  deliverHeldInputToCurrentOwners,
  type CommitOwnershipTransferResult
} from './window-ownership-commit'
import {
  quiesceAffectedSources,
  type QuiescedTransferRecord
} from './window-ownership-quiesce-sources'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'

const MAX_REQUIESCE_ROUNDS = 2

function mergeHeldInputMaps(
  target: Map<string, MainHeldPtyInputSegment[]>,
  incoming: ReadonlyMap<string, readonly MainHeldPtyInputSegment[]>
): void {
  for (const [ptyId, segments] of incoming) {
    appendMainHeldPtyInput(target, ptyId, segments)
  }
}

function abortQuiescedTransfers(
  ports: WindowOwnershipPorts,
  transfers: readonly QuiescedTransferRecord[]
): void {
  for (const { sourceKey, transferId } of transfers) {
    if (ports.windows.isLive(sourceKey)) {
      ports.windows.notifyReleaseAborted(sourceKey, transferId)
    }
  }
}

function abortUncommittedQuiescedTransfers(
  ports: WindowOwnershipPorts,
  transfers: readonly QuiescedTransferRecord[],
  appliedChanges: readonly WorkspaceOwnerChange[]
): void {
  if (transfers.length === 0) {
    return
  }
  const appliedBySource = new Map<string, Set<WorkspaceIdentity>>()
  for (const change of appliedChanges) {
    let set = appliedBySource.get(change.fromWindowKey)
    if (!set) {
      set = new Set()
      appliedBySource.set(change.fromWindowKey, set)
    }
    set.add(change.workspace)
  }
  for (const { sourceKey, transferId, workspaces } of transfers) {
    const applied = appliedBySource.get(sourceKey)
    if (workspaces.some((ws) => !applied?.has(ws)) && ports.windows.isLive(sourceKey)) {
      ports.windows.notifyReleaseAborted(sourceKey, transferId)
    }
  }
}

/**
 * Quiesce live source windows and commit atomically, re-quiescing newly-exposed sources (R4).
 * Releases input holds on every exit path where a quiesced workspace did not commit (H1).
 */
export async function quiesceAndCommitLoop(params: {
  readonly state: WindowOwnershipState
  readonly ports: WindowOwnershipPorts
  readonly initialChanges: readonly WorkspaceOwnerChange[]
  readonly locked: Set<WorkspaceIdentity>
  readonly quiesceTimeoutMs: number
  readonly targetWindowKey?: string
  readonly beforeCommit?: () => boolean
  readonly skipQuiesceForWindows?: ReadonlySet<string>
  readonly getClosingWindows?: () => ReadonlySet<string>
  readonly discardUnsavedBrowserPages?: boolean
  readonly retry?: OwnershipMoveFailedRetry
  readonly commit: (args: {
    readonly heldInputByPty: ReadonlyMap<string, readonly MainHeldPtyInputSegment[]>
    readonly deliveredHeldPtys: Set<string>
    readonly quiescedWorkspacesBySource: ReadonlyMap<string, ReadonlySet<WorkspaceIdentity>>
    readonly allowReQuiesce: boolean
  }) => CommitOwnershipTransferResult
}): Promise<
  { readonly ok: true } | { readonly ok: false; readonly code: 'target_failed' | 'commit_failed' }
> {
  const { state, ports, locked, quiesceTimeoutMs, targetWindowKey, skipQuiesceForWindows, commit } =
    params
  const checkProtected = params.discardUnsavedBrowserPages !== true
  const heldInputByPty = new Map<string, MainHeldPtyInputSegment[]>()
  const deliveredHeldPtys = new Set<string>()
  const quiescedWorkspacesBySource = new Map<string, Set<WorkspaceIdentity>>()
  const quiescedTransfers: QuiescedTransferRecord[] = []
  let changesToQuiesce = params.initialChanges
  let settled = false

  try {
    for (let round = 0; round <= MAX_REQUIESCE_ROUNDS; round += 1) {
      const closingWindows = params.getClosingWindows?.()
      if (changesToQuiesce.length > 0) {
        const roundResult = await quiesceAffectedSources({
          state,
          ports,
          diff: { changes: changesToQuiesce, batches: [] },
          quiesceTimeoutMs,
          skipWindows: skipQuiesceForWindows,
          closingWindows,
          discardUnsavedBrowserPages: params.discardUnsavedBrowserPages
        })
        mergeHeldInputMaps(heldInputByPty, roundResult.heldInputByPty)
        for (const transfer of roundResult.quiescedTransfers) {
          let set = quiescedWorkspacesBySource.get(transfer.sourceKey)
          if (!set) {
            set = new Set()
            quiescedWorkspacesBySource.set(transfer.sourceKey, set)
          }
          for (const ws of transfer.workspaces) {
            set.add(ws)
          }
          quiescedTransfers.push(transfer)
        }
        if (roundResult.failedSources.length > 0) {
          settled = true
          deliverHeldInputToCurrentOwners(state, ports, heldInputByPty, deliveredHeldPtys)
          abortQuiescedTransfers(ports, quiescedTransfers)
          const failureTarget = targetWindowKey ?? changesToQuiesce[0]?.toWindowKey ?? ''
          const failedReason = roundResult.failedSources[0]!.reason
          const reasonBySource = new Map(
            roundResult.failedSources.map((failure) => [failure.sourceKey, failure.reason])
          )
          const affectedWorkspaces = [
            ...new Set([
              ...changesToQuiesce.map((c) => c.workspace),
              ...quiescedTransfers.flatMap((t) => t.workspaces)
            ])
          ]
          const sources = new Set([
            ...roundResult.failedSources.map((failure) => failure.sourceKey),
            ...quiescedTransfers.map((t) => t.sourceKey)
          ])
          for (const source of sources) {
            if (!ports.windows.isLive(source)) {
              continue
            }
            const sourceReason =
              reasonBySource.get(source) ??
              (failedReason === 'unsaved_browser_page'
                ? 'other_window_unsaved_browser_page'
                : failedReason)
            ports.windows.sendMoveFailed(source, {
              workspaces: affectedWorkspaces,
              targetWindowKey: failureTarget,
              reason: sourceReason,
              ...(sourceReason === 'unsaved_browser_page' && params.retry
                ? { retry: params.retry }
                : {})
            })
          }
          return { ok: false, code: 'commit_failed' }
        }
      }
      if (params.beforeCommit && !params.beforeCommit()) {
        return { ok: false, code: 'commit_failed' }
      }
      if (checkProtected && params.getClosingWindows && ports.windows.hasSyncProtectedClientPages) {
        const protectedSources = [...params.getClosingWindows()].filter(
          (source) =>
            !skipQuiesceForWindows?.has(source) &&
            ports.windows.isLive(source) &&
            ports.windows.hasSyncProtectedClientPages?.(source) === true
        )
        if (protectedSources.length > 0) {
          settled = true
          deliverHeldInputToCurrentOwners(state, ports, heldInputByPty, deliveredHeldPtys)
          abortQuiescedTransfers(ports, quiescedTransfers)
          const failureTarget = targetWindowKey ?? changesToQuiesce[0]?.toWindowKey ?? ''
          const affectedWorkspaces = [
            ...new Set([
              ...changesToQuiesce.map((c) => c.workspace),
              ...quiescedTransfers.flatMap((t) => t.workspaces)
            ])
          ]
          const protectedSet = new Set(protectedSources)
          const notifySources = new Set([
            ...protectedSources,
            ...quiescedTransfers.map((t) => t.sourceKey)
          ])
          for (const source of notifySources) {
            if (!ports.windows.isLive(source)) {
              continue
            }
            const isProtected = protectedSet.has(source)
            ports.windows.sendMoveFailed(source, {
              workspaces: affectedWorkspaces,
              targetWindowKey: failureTarget,
              reason: isProtected ? 'unsaved_browser_page' : 'other_window_unsaved_browser_page',
              ...(isProtected && params.retry ? { retry: params.retry } : {})
            })
          }
          return { ok: false, code: 'commit_failed' }
        }
      }
      const attempt = commit({
        heldInputByPty,
        deliveredHeldPtys,
        quiescedWorkspacesBySource,
        allowReQuiesce: round < MAX_REQUIESCE_ROUNDS
      })
      if (!attempt.ok && attempt.code === 'needs_quiesce') {
        for (const change of attempt.unquiescedChanges) {
          if (!locked.has(change.workspace)) {
            locked.add(change.workspace)
            state.lockWorkspaces([change.workspace])
          }
        }
        changesToQuiesce = attempt.unquiescedChanges
        continue
      }
      settled = true
      if (!attempt.ok) {
        abortQuiescedTransfers(ports, quiescedTransfers)
        return attempt
      }
      abortUncommittedQuiescedTransfers(ports, quiescedTransfers, attempt.appliedChanges)
      return { ok: true }
    }
    settled = true
    deliverHeldInputToCurrentOwners(state, ports, heldInputByPty, deliveredHeldPtys)
    abortQuiescedTransfers(ports, quiescedTransfers)
    const affectedWorkspaces = [
      ...new Set([
        ...changesToQuiesce.map((c) => c.workspace),
        ...quiescedTransfers.flatMap((t) => t.workspaces)
      ])
    ]
    const sources = new Set([
      ...changesToQuiesce.map((c) => c.fromWindowKey),
      ...quiescedTransfers.map((t) => t.sourceKey)
    ])
    const failureTarget = targetWindowKey ?? changesToQuiesce[0]?.toWindowKey ?? ''
    for (const source of sources) {
      if (ports.windows.isLive(source)) {
        ports.windows.sendMoveFailed(source, {
          workspaces: affectedWorkspaces,
          targetWindowKey: failureTarget,
          reason: 'requiesce_limit_exceeded'
        })
      }
    }
    return { ok: false, code: 'commit_failed' }
  } finally {
    if (!settled) {
      deliverHeldInputToCurrentOwners(state, ports, heldInputByPty, deliveredHeldPtys)
      abortQuiescedTransfers(ports, quiescedTransfers)
    }
  }
}
