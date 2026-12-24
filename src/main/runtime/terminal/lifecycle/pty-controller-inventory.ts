import type * as PtyControllerContract from './runtime-pty-controller-contract'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import {
  type ExecutionHostId,
  getConnectionExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  PTY_CONTROLLER_LIST_PROVIDER_MARGIN_MS,
  PTY_CONTROLLER_LIST_TIMEOUT_MS
} from './pty-controller-inventory-budget'
import { getPtyExecutionHost } from '../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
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

/** The controller's running terminals, refusing a listing that a newer one or a lifecycle change outdated. */
export class PtyControllerInventory {
  private sequence = 0
  private aggregateGeneration = 0
  private readonly generationByProvider = new Map<string, number>()

  /** The newest aggregate listing, which a superseded targeted read can join. */
  private latestAggregateListing: {
    generation: number
    processes: Promise<HostScopedPtyProcesses>
    opts: { deadlineMs: number; includeForegroundProcessEvidence?: boolean }
  } | null = null

  constructor(
    private readonly getController: () => PtyControllerContract.RuntimePtyController | null
  ) {}

  /** Pending polls cannot invalidate an answer; newer accepted answers and lifecycle changes can. */
  async list(
    targeted: boolean,
    deadline: number | undefined,
    connectionId: string | null | undefined,
    inventoryOptions: PtyControllerContract.PtyInventoryRefreshOptions | undefined
  ): Promise<PtyInventoryListing | null> {
    const controller = this.getController()
    if (!controller?.listProcesses) {
      return null
    }
    let generation = ++this.sequence
    const providerKey = getConnectionExecutionHostId(connectionId)
    // Why one deadline: joining newer listings must not extend a deadline-free read without end.
    const overallDeadline = deadline ?? Date.now() + PTY_CONTROLLER_LIST_TIMEOUT_MS
    const listBudget = () =>
      Math.max(1, Math.min(PTY_CONTROLLER_LIST_TIMEOUT_MS, overallDeadline - Date.now()))
    const listBudgetMs = listBudget()
    const providerListOpts = {
      deadlineMs: Date.now() + Math.max(1, listBudgetMs - PTY_CONTROLLER_LIST_PROVIDER_MARGIN_MS),
      ...(inventoryOptions?.includeForegroundProcessEvidence === undefined
        ? {}
        : { includeForegroundProcessEvidence: inventoryOptions.includeForegroundProcessEvidence })
    }
    const processes =
      connectionId === undefined && controller.listProcessesWithHostScope
        ? controller.listProcessesWithHostScope(providerListOpts)
        : controller
            .listProcesses(connectionId === undefined ? undefined : providerKey, providerListOpts)
            .then((listed) => ({ processes: listed, hostIds: [providerKey] }))
    if (connectionId === undefined) {
      this.latestAggregateListing = { generation, processes, opts: providerListOpts }
    }
    const isCurrent = () =>
      connectionId === undefined
        ? this.aggregateGeneration <= generation &&
          ![...this.generationByProvider.values()].some((provider) => provider > generation)
        : (this.generationByProvider.get(providerKey) ?? 0) <= generation &&
          this.aggregateGeneration <= generation
    let result = await withTimeoutResult(processes, listBudgetMs)
    // A newer census can satisfy a superseded read without another provider request.
    while (result.ok && targeted && connectionId === undefined && !isCurrent()) {
      const newer = this.latestAggregateListing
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
        this.aggregateGeneration = generation
      } else {
        this.generationByProvider.set(providerKey, generation)
        pruneOldestMapEntry(this.generationByProvider, 512)
      }
    }
    return { ...result.value, stale }
  }

  /** The PTY was admitted or exited: a pending census of its host predates that. */
  invalidateForPty(ptyId: string, connectionId: string | null | undefined): void {
    const generation = ++this.sequence
    const hostId = getPtyExecutionHost(ptyId)
    if (hostId === 'foreign' || (hostId && parseExecutionHostId(hostId)?.kind === 'runtime')) {
      this.aggregateGeneration = generation
      return
    }
    const providerKey = hostId ?? getConnectionExecutionHostId(connectionId)
    // A pending census predates this admission or exit, including legacy IDs without an incarnation.
    this.generationByProvider.set(providerKey, generation)
  }
}
