import { parseAppSshPtyId } from '#shared/remote-runtime/ssh/ssh-pty-id'
import { getConnectionExecutionHostId } from '#shared/execution-host/execution-host'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import type { RuntimeLegacyWorkerTerminalRecoveryController } from './runtime-legacy-worker-terminal-recovery-controller'
import {
  isAbsentLegacyWorkerTerminalProvenExited,
  reconcileLegacyWorkerCandidate
} from './runtime-legacy-worker-terminal-recovery-candidate'
import type {
  LegacyWorkerRecoveryOptions,
  LegacyWorkerRecoveryPorts,
  LegacyWorkerRecoveryResolution,
  LegacyWorkerRecoveryWorkspace,
  LegacyWorkerTerminalRecoveryResult
} from './structured-sessions/runtime-legacy-worker-terminal-recovery-types'

type RecoveryPlan = ReturnType<LegacyWorkerRecoveryPorts['preparePlan']>

type ProviderWork = {
  connectionId: string | null
  /** `workspace` is null when the worker's workspace is gone. */
  entries: {
    candidate: RecoveryPlan['candidates'][number]
    workspace: LegacyWorkerRecoveryWorkspace | null
  }[]
}

export async function runLegacyWorkerTerminalRecovery(
  controller: RuntimeLegacyWorkerTerminalRecoveryController,
  ports: LegacyWorkerRecoveryPorts,
  options: LegacyWorkerRecoveryOptions
): Promise<LegacyWorkerTerminalRecoveryResult> {
  const plan =
    options.retry && options.dispatchIds
      ? ports.preparePlan(options.dispatchIds)
      : ports.preparePlan()
  const retryDispatchIds =
    options.retry && options.dispatchIds ? new Set(options.dispatchIds) : null
  const deferredDispatchIds = new Set(plan.ambiguousDispatchIds)
  const pendingResolutions: LegacyWorkerRecoveryResolution[] = []
  const workspaceById = new Map<string, Promise<LegacyWorkerRecoveryWorkspace>>()
  const providers = new Map<string, ProviderWork>()
  for (const candidate of plan.candidates) {
    // A worker already resuming after a restart has its own terminal coming; this pass leaves it be.
    if (
      (retryDispatchIds && !retryDispatchIds.has(candidate.dispatchId)) ||
      ports.isResuming?.(candidate.dispatchId)
    ) {
      continue
    }
    const sshPty = parseAppSshPtyId(candidate.ptyId)
    if (!isPtyInThisPass(candidate.ptyId, sshPty, ports, options)) {
      deferredDispatchIds.add(candidate.dispatchId)
      continue
    }
    try {
      let resolution = workspaceById.get(candidate.worktreeId)
      if (!resolution) {
        resolution = ports.resolveWorkspace(candidate)
        workspaceById.set(candidate.worktreeId, resolution)
      }
      const workspace = await resolution
      if (isWorkspaceInThisPass(workspace.scope.connectionId, sshPty, ports, options)) {
        addProviderWork(providers, workspace.scope.connectionId, { candidate, workspace })
      } else {
        deferredDispatchIds.add(candidate.dispatchId)
      }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'selector_not_found') {
        addProviderWork(providers, sshPty?.connectionId ?? null, { candidate, workspace: null })
      } else {
        deferredDispatchIds.add(candidate.dispatchId)
      }
    }
  }
  // One listing per pass answers for every absent local worker.
  let localForExitProof: ReturnType<typeof ports.listLocalForExitProof> | undefined
  const listLocalForExitProof = () => (localForExitProof ??= ports.listLocalForExitProof())
  for (const provider of providers.values()) {
    const resolvedWorktrees = [
      ...new Map(
        provider.entries.flatMap(({ workspace }) =>
          workspace ? [[workspace.resolved.id, workspace.resolved] as const] : []
        )
      ).values()
    ]
    const inventory = await ports.refreshInventory(resolvedWorktrees, provider.connectionId)
    const hostId = getConnectionExecutionHostId(provider.connectionId)
    if (!inventory || !inventory.queriedHostIds.has(hostId)) {
      provider.entries.forEach(({ candidate }) => deferredDispatchIds.add(candidate.dispatchId))
      continue
    }
    for (const { candidate, workspace } of provider.entries) {
      if (!workspace) {
        const identity = inventory.terminalIdentityByPtyId.get(candidate.ptyId)
        if (
          (!inventory.allLivePtyIds.has(candidate.ptyId) &&
            (await isAbsentLegacyWorkerTerminalProvenExited(
              ports,
              candidate,
              provider.connectionId,
              listLocalForExitProof
            ))) ||
          (identity &&
            (identity.handle !== candidate.terminalHandle ||
              identity.incarnationId !== candidate.incarnationId))
        ) {
          pendingResolutions.push({ candidate, resolution: 'exited', hostId })
        } else {
          deferredDispatchIds.add(candidate.dispatchId)
        }
        continue
      }
      await reconcileLegacyWorkerCandidate({
        controller,
        ports,
        options,
        candidate,
        workspace,
        resolvedWorktrees,
        inventory,
        listLocalForExitProof,
        deferredDispatchIds,
        pendingResolutions
      })
    }
  }
  const persistedDispatchIds =
    pendingResolutions.length > 0 ? await ports.persist(pendingResolutions) : new Set<string>()
  const settled = settleResolutions(
    controller,
    ports,
    pendingResolutions,
    persistedDispatchIds,
    deferredDispatchIds
  )
  const result = {
    ...settled,
    deferredDispatchIds: [...deferredDispatchIds]
  }
  ports.updateRetry(plan, deferredDispatchIds, options)
  // Rediscover owning-provider terminals before completing releases.
  if (!options.retry || pendingResolutions.length > 0 || ports.hasRequestedReleases()) {
    controller.trackBackgroundWork(
      ports.reconcileRequestedReleases().catch((error) => {
        console.warn('[orchestration] worker terminal release reconciliation failed', { error })
      })
    )
  }
  return result
}

/** A pass covers one connection, or this computer where its terminals outlive the app. */
function isPtyInThisPass(
  ptyId: string,
  sshPty: ReturnType<typeof parseAppSshPtyId>,
  ports: LegacyWorkerRecoveryPorts,
  options: LegacyWorkerRecoveryOptions
): boolean {
  const ptyHost = getPtyExecutionHost(ptyId)
  return !(
    ptyHost === 'foreign' ||
    (ptyHost !== null && !sshPty) ||
    (sshPty?.connectionId ?? undefined) !== options.connectionId ||
    (!sshPty && !ports.canRecoverPersistentLocalPtys())
  )
}

/** The workspace must be on the same connection as the terminal and the pass. */
function isWorkspaceInThisPass(
  connectionId: string | null,
  sshPty: ReturnType<typeof parseAppSshPtyId>,
  ports: LegacyWorkerRecoveryPorts,
  options: LegacyWorkerRecoveryOptions
): boolean {
  return connectionId
    ? options.connectionId === connectionId && sshPty?.connectionId === connectionId
    : options.connectionId === undefined && sshPty === null && ports.canRecoverPersistentLocalPtys()
}

function addProviderWork(
  providers: Map<string, ProviderWork>,
  connectionId: string | null,
  entry: ProviderWork['entries'][number]
): void {
  const providerKey = connectionId === null ? 'local' : `ssh:${connectionId}`
  const provider = providers.get(providerKey) ?? { connectionId, entries: [] }
  provider.entries.push(entry)
  providers.set(providerKey, provider)
}

/** Acts on each saved verdict; one that was not saved, or not taken up, is deferred. */
function settleResolutions(
  controller: RuntimeLegacyWorkerTerminalRecoveryController,
  ports: LegacyWorkerRecoveryPorts,
  resolutions: readonly LegacyWorkerRecoveryResolution[],
  persistedDispatchIds: ReadonlySet<string>,
  deferredDispatchIds: Set<string>
): Pick<LegacyWorkerTerminalRecoveryResult, 'adoptedDispatchIds' | 'exitedDispatchIds'> {
  const adoptedDispatchIds: string[] = []
  const exitedDispatchIds: string[] = []
  for (const { candidate, resolution } of resolutions) {
    if (!persistedDispatchIds.has(candidate.dispatchId)) {
      deferredDispatchIds.add(candidate.dispatchId)
      continue
    }
    if (resolution === 'adopted') {
      controller.addRecoveredPty(candidate.ptyId)
      ports.notifyResolution(candidate, 'adopted')
      adoptedDispatchIds.push(candidate.dispatchId)
      continue
    }
    ports.rollback(candidate)
    if (ports.holdForRestartResume?.(candidate)) {
      // Its surface and resume record are retired as for any lost terminal; the conversation reopens elsewhere.
      ports.notifyResolution(candidate, 'exited')
      continue
    }
    if (!ports.reconcileMissing(candidate)) {
      deferredDispatchIds.add(candidate.dispatchId)
      continue
    }
    ports.notifyResolution(candidate, 'exited')
    exitedDispatchIds.push(candidate.dispatchId)
  }
  return { adoptedDispatchIds, exitedDispatchIds }
}
