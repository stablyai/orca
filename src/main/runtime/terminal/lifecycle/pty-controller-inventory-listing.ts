import { OrcaRuntimeWithRefreshPtyWorktreeRecordsFromController } from './pty-worktree-refresh'
import type * as PtyControllerContract from './runtime-pty-controller-contract'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import {
  type ExecutionHostId,
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import {
  PTY_CONTROLLER_LIST_PROVIDER_MARGIN_MS,
  PTY_CONTROLLER_LIST_TIMEOUT_MS
} from './pty-controller-inventory-budget'
import { getLocalPtyBackendId } from '../../../../shared/terminal/pty/lifecycle/pty-backend-id'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'

function pruneOldestMapEntry<K, V>(map: Map<K, V>, maxEntries: number): void {
  if (map.size <= maxEntries) {
    return
  }
  const oldest = map.keys().next()
  if (!oldest.done) {
    map.delete(oldest.value)
  }
}

type HostScopedPtyProcesses = { processes: PtyProcessInfo[]; hostIds: ExecutionHostId[] }

export type PtyInventoryListing = HostScopedPtyProcesses & { stale: boolean }

export abstract class OrcaRuntimeWithPtyControllerInventoryListing extends OrcaRuntimeWithRefreshPtyWorktreeRecordsFromController {
  /** The newest aggregate listing, which a superseded targeted read can join. */
  private latestAggregatePtyInventoryListing: {
    generation: number
    processes: Promise<HostScopedPtyProcesses>
    opts: { deadlineMs: number; includeForegroundProcessEvidence?: boolean }
  } | null = null

  /** Pending polls cannot invalidate an answer; newer accepted answers and lifecycle changes can. */
  protected async listPtyControllerInventory(
    targeted: boolean,
    deadline: number | undefined,
    connectionId: string | null | undefined,
    inventoryOptions: PtyControllerContract.PtyInventoryRefreshOptions | undefined
  ): Promise<PtyInventoryListing | null> {
    const localBackend = inventoryOptions?.localBackend
    if (localBackend && connectionId !== null) {
      return null
    }
    const controller = this.ptyController
    if (!controller?.listProcesses) {
      return null
    }
    let generation = ++this.ptyControllerInventorySequence
    const providerKey = getConnectionExecutionHostId(connectionId)
    const scopedKey = localBackend ? 'local-backend:'.concat(localBackend) : undefined
    const generationOf = (key: string) =>
      this.ptyControllerInventoryGenerationByProvider.get(key) ?? 0
    // Why one deadline: joining newer listings must not extend a deadline-free read without end.
    const overallDeadline = deadline ?? Date.now() + PTY_CONTROLLER_LIST_TIMEOUT_MS
    const listBudget = () =>
      Math.max(1, Math.min(PTY_CONTROLLER_LIST_TIMEOUT_MS, overallDeadline - Date.now()))
    const listBudgetMs = listBudget()
    const providerListOpts = {
      deadlineMs: Date.now() + Math.max(1, listBudgetMs - PTY_CONTROLLER_LIST_PROVIDER_MARGIN_MS),
      ...(localBackend ? { localBackend } : {}),
      ...(inventoryOptions?.includeForegroundProcessEvidence === undefined
        ? {}
        : { includeForegroundProcessEvidence: inventoryOptions.includeForegroundProcessEvidence })
    }
    const processes =
      connectionId === undefined && controller.listProcessesWithHostScope
        ? controller.listProcessesWithHostScope(providerListOpts)
        : controller
            .listProcesses(connectionId === undefined ? undefined : providerKey, providerListOpts)
            .then((listed) => ({
              processes: localBackend
                ? listed.filter((pty) => getLocalPtyBackendId(pty.id) === localBackend)
                : listed,
              // A backend-only census must never certify host-wide absence.
              hostIds: localBackend ? [] : [providerKey]
            }))
    if (connectionId === undefined) {
      this.latestAggregatePtyInventoryListing = { generation, processes, opts: providerListOpts }
    }
    const isCurrent = () =>
      connectionId === undefined
        ? this.ptyControllerAggregateInventoryGeneration <= generation &&
          ![...this.ptyControllerInventoryGenerationByProvider.values()].some(
            (provider) => provider > generation
          )
        : generationOf(providerKey) <= generation &&
          this.ptyControllerAggregateInventoryGeneration <= generation &&
          (scopedKey
            ? generationOf(scopedKey) <= generation
            : providerKey !== LOCAL_EXECUTION_HOST_ID ||
              (generationOf('local-backend:default') <= generation &&
                generationOf('local-backend:rex') <= generation))
    let result = await withTimeoutResult(processes, listBudgetMs)
    // A newer census can satisfy a superseded read without another provider request.
    while (result.ok && targeted && connectionId === undefined && !isCurrent()) {
      const newer = this.latestAggregatePtyInventoryListing
      // Never another read's question: same evidence asked, and as long to wait for slow hosts.
      if (
        !newer ||
        newer.generation <= generation ||
        newer.opts.includeForegroundProcessEvidence !==
          providerListOpts.includeForegroundProcessEvidence ||
        newer.opts.deadlineMs < providerListOpts.deadlineMs
      ) {
        break
      }
      generation = newer.generation
      result = await withTimeoutResult(newer.processes, listBudget())
    }
    if (!result.ok) {
      return null
    }
    const stale = !isCurrent()
    if (!stale && inventoryOptions?.supersedesPendingListings !== false) {
      if (connectionId === undefined) {
        this.ptyControllerAggregateInventoryGeneration = generation
      } else {
        this.ptyControllerInventoryGenerationByProvider.set(scopedKey ?? providerKey, generation)
        pruneOldestMapEntry(this.ptyControllerInventoryGenerationByProvider, 512)
      }
    }
    return { ...result.value, stale }
  }
}
