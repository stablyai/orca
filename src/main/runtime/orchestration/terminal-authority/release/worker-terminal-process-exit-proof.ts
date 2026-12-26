import { withTimeoutResult } from '../../../../../shared/concurrency/promise-timeout-fallback'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { parseWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import { readSystemBootId } from '../../../../system/system-boot'
import { PTY_CONTROLLER_LIST_TIMEOUT_MS } from '../../../terminal/lifecycle/pty-controller-inventory-budget'
import type { RuntimePtyController } from '../../../terminal/lifecycle/runtime-pty-controller-contract'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { observeStructuredWorker } from '../structured-sessions/structured-worker-authority'
import { sessionIdFromStructuredWorkerIncarnation } from '../structured-sessions/structured-worker-identity'
import { InProcessWorkerExitEvidence } from './in-process-worker-exit-evidence'
import { localWorkerTerminalStartedInEarlierBoot } from './worker-terminal-boot-exit-proof'
import {
  classifyIndexedWorkerTerminalProcessIncarnation,
  indexWorkerTerminalProcesses,
  type WorkerTerminalHostInventory
} from './worker-terminal-process-liveness'

export type WorkerTerminalProcessExitProofHost = {
  getOrchestrationDb(): OrchestrationDb | null
  getController(): Pick<
    RuntimePtyController,
    'listLocalProcessesForExitProof' | 'listProcesses'
  > | null
}

/** Proves from its host's process list whether a worker terminal's process has exited. */
export class WorkerTerminalProcessExitProof {
  private readonly inProcessExits = new InProcessWorkerExitEvidence()

  constructor(private readonly host: WorkerTerminalProcessExitProofHost) {}

  /** `inventories`, shared across one sweep's calls, lists each host once instead of once per call. */
  async inspectLiveness(
    processIncarnation: string,
    serializedHostScope: string | null,
    inventories?: Map<string, Promise<WorkerTerminalHostInventory | null>>
  ): Promise<'live' | 'exited' | 'unverifiable'> {
    const structuredSessionId = sessionIdFromStructuredWorkerIncarnation(processIncarnation)
    if (structuredSessionId) {
      // Structured sessions have no PTY; consult durable records through /clear successors. The in-memory registry vanishes at settlement, so absence there proves no exit.
      return observeStructuredWorker({ sessionId: structuredSessionId }).status
    }
    const hostScope = parseWorkerTerminalHostScope(serializedHostScope)
    if (!hostScope) {
      return 'unverifiable'
    }
    const hostId =
      hostScope.kind === 'ssh' ? toSshExecutionHostId(hostScope.targetId) : LOCAL_EXECUTION_HOST_ID
    let listing = inventories?.get(hostId) ?? null
    if (!listing) {
      listing = this.listHostInventory(hostId)
      if (listing) {
        inventories?.set(hostId, listing)
      }
    }
    const provenExitedLocally = async (): Promise<boolean> =>
      hostScope.kind !== 'ssh' && (await this.isLocalExitProven(processIncarnation))
    const inventory = listing ? await listing : null
    if (!inventory) {
      return (await provenExitedLocally()) ? 'exited' : 'unverifiable'
    }
    // Check live matches and authoritative daemon listings first so live in-process PTYs never touch SQLite.
    const direct = classifyIndexedWorkerTerminalProcessIncarnation(
      processIncarnation,
      inventory.index,
      !inventory.inProcessOwner
    )
    if (direct !== 'unverifiable' || !inventory.inProcessOwner) {
      return direct
    }
    // Absence from this process's own provider proves nothing alone; the PTY may live in a daemon it never reached.
    const absenceProvesExit = await provenExitedLocally()
    return classifyIndexedWorkerTerminalProcessIncarnation(
      processIncarnation,
      inventory.index,
      absenceProvesExit
    )
  }

  /** An exit this process saw or a PTY from an earlier boot is proof even when no listing answers.
   *  The caller vouches the terminal is local. */
  async isLocalExitProven(processIncarnation: string): Promise<boolean> {
    const db = this.host.getOrchestrationDb()
    return (
      this.inProcessExits.has(db, processIncarnation) ||
      localWorkerTerminalStartedInEarlierBoot(db, processIncarnation, await readSystemBootId())
    )
  }

  /** An SSH relay answers only for its own host; locally, the provider that answered decides what silence means. */
  listHostInventory(hostId: ExecutionHostId): Promise<WorkerTerminalHostInventory | null> | null {
    const controller = this.host.getController()
    const listed =
      hostId === LOCAL_EXECUTION_HOST_ID
        ? controller?.listLocalProcessesForExitProof?.()
        : controller?.listProcesses?.(hostId).then((processes) => ({
            processes,
            inProcessOwner: false
          }))
    if (!listed) {
      return null
    }
    return withTimeoutResult(listed, PTY_CONTROLLER_LIST_TIMEOUT_MS).then((result) =>
      result.ok
        ? {
            index: indexWorkerTerminalProcesses(result.value.processes),
            inProcessOwner: result.value.inProcessOwner
          }
        : null
    )
  }

  recordInProcessExit(processIncarnation: string): void {
    this.inProcessExits.record(this.host.getOrchestrationDb(), processIncarnation)
  }
}
