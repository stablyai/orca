import { PANE_NOT_LIVE_ERROR } from '../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import type { PtySpawnOperationState } from './spawn-operation-state'
import type { AdoptStablePaneResult } from './spawn-types'
import {
  resolveEarlyPaneKey,
  resolveEarlyPaneSpawnReservationKey
} from '../pane/spawn-pane-coordinates'
import { consumeExitedPaneOperation } from '../pane/adopt-stable'
import {
  codexReattachedHomeRouteField,
  snapshotCodexPaneHomeRoutes
} from '../../../pty/host-env/codex-home'
import { allocatePtyLifecycleSequence } from '../../../pty/host-env/types'
import { resolveStablePaneOwner } from '../pane/stable-owner'
import { getAppPtyId } from '../../../providers/pty/registry'
import { ptyOwnership, ptyIncarnationById } from '../../../providers/pty/ownership-state'
import { attachOnlyViewOf } from '../pane/attach-only-view'
import { pendingRuntimePaneCreatesByOwnerKey } from '../pane/spawn-reservation'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ensureWslHookRelayForReattach } from '../../../agent-hooks/wsl-relay/wsl-hook-relay-reattach'
import { matchTerminalPaneAccount } from '../../../runtime/terminal/identity/terminal-pane-account-match'
import * as accounts from '../../../pty/pane/terminal-pane-account-registry'

let resumeAccounts: Promise<boolean> | undefined

export async function beginPtySpawn(
  ctx: PtySpawnOperationState,
  renderer?: boolean
): Promise<AdoptStablePaneResult | null> {
  const args = ctx.args
  // Capture lifecycle and home routes once, before startup can yield.
  ctx.codexHomeLaunchStartedAt = !args.connectionId ? new Date() : undefined
  ctx.codexHomeLaunchStartedSequence = !args.connectionId
    ? allocatePtyLifecycleSequence()
    : undefined
  const paneKey = resolveEarlyPaneKey(args)
  const owner = resolveStablePaneOwner(
    ctx.deps.runtime,
    ctx.deps.store,
    paneKey,
    args.worktreeId,
    args.connectionId
  )
  ctx.reattachedCodexHomeRoutes = !args.connectionId
    ? new Map(
        snapshotCodexPaneHomeRoutes([
          ctx.preAdoptedStablePane?.result.id,
          owner?.ptyId,
          args.sessionId ? getAppPtyId(args.connectionId, args.sessionId) : undefined
        ])
      )
    : new Map()
  if (!args.connectionId && args.resumeOrigin === 'saved' && args.launchAgent === 'codex') {
    ctx.savedCodexAccountId = await savedAccount()
  }
  async function savedAccount() {
    const session = args.resumeProviderSession
    if (
      !session?.transcriptPath ||
      !paneKey ||
      !owner?.persistedIncarnationId ||
      ctx.preAdoptedStablePane ||
      !(await (resumeAccounts ??= accounts.warmTerminalPaneAccounts()))
    ) {
      return
    }
    const match = matchTerminalPaneAccount(accounts.peekTerminalPaneAccount(owner.ptyId), {
      provider: 'codex',
      paneKey,
      incarnationId: owner.persistedIncarnationId,
      sessionId: session.id
    })
    return match.matched ? (match.accountId ?? undefined) : undefined
  }
  // When overlapping a cold deferred daemon start, let provider-independent planning run in parallel
  // and only gate here if an in-flight runtime pane creation must be adopted.
  const startup = ctx.deferredStartupPromise
    ? undefined
    : ctx.deps.getLocalPtyStartupPromise(getConnectionExecutionHostId(args.connectionId))
  if (startup) {
    await startup
  }
  ctx.cwd = ctx.deps.resolvePtySpawnStartupCwd(
    args.worktreeId,
    args.cwd,
    undefined,
    args.connectionId
  )
  // Inherited producers and replacements already own this acquisition and must never await themselves.
  if (
    ctx.paneSpawnOperation ||
    ctx.paneSpawnReservation ||
    ctx.preAdoptedStablePane?.materialized
  ) {
    return null
  }
  if (
    attachOnlyViewOf(args) &&
    !args.connectionId &&
    args.worktreeId &&
    paneKey &&
    args.sessionId
  ) {
    const replacement = ctx.deps.runtime?.parts.restarts.pendingPaneReplacement(
      args.worktreeId,
      paneKey,
      args.sessionId
    )
    if (replacement) {
      if (!(await replacement)) {
        throw new Error(PANE_NOT_LIVE_ERROR)
      }
      return null
    }
  }
  const key = resolveEarlyPaneSpawnReservationKey(args)
  const pending = key ? pendingRuntimePaneCreatesByOwnerKey.get(key) : undefined
  if (!pending) {
    return null
  }
  if (ctx.deferredStartupPromise) {
    await ctx.deferredStartupPromise
  }
  const created = await pending.promise
  if (
    pending.operation?.acquisition?.reservation.outcome?.kind === 'registration-exited' &&
    args.tabId &&
    args.leafId
  ) {
    return consumeExitedPaneOperation(
      ctx.deps.runtime,
      ctx.deps.store,
      { ...args, tabId: args.tabId, leafId: args.leafId, renderer },
      pending.operation
    )
  }
  if (
    attachOnlyViewOf(args) &&
    created &&
    created.id === args.sessionId &&
    (created.coldRestore || typeof created.snapshot === 'string') &&
    ptyOwnership.has(created.id) &&
    (created.incarnationId === undefined ||
      ptyIncarnationById.get(created.id) === created.incarnationId)
  ) {
    return {
      result: created,
      owner: { ptyId: created.id, tabId: args.tabId!, leafId: args.leafId! },
      materialized: true
    }
  }
  return null
}

export function reportPtyPaneAdoption(
  ctx: PtySpawnOperationState,
  adopted: AdoptStablePaneResult
): void {
  if (adopted.outcome?.kind === 'registration-exited') {
    return
  }
  ensureWslHookRelayForReattach(adopted.result, ctx.args.connectionId)
  ctx.deps.options?.onCodexHomePtySpawned?.({
    id: adopted.result.id,
    codexHomePath: null,
    reattached: true,
    startedAt: ctx.codexHomeLaunchStartedAt,
    startedSequence: ctx.codexHomeLaunchStartedSequence,
    ...codexReattachedHomeRouteField(ctx.reattachedCodexHomeRoutes, adopted.result.id, true)
  })
}
