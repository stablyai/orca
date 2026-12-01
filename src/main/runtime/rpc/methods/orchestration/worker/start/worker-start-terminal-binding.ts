import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { writeInDispatchAssigneeLane } from '../../../../../orchestration/addressing/session-lineage/dispatch-assignee-lane'
import type { placedWorkerParty } from '../follow-up/worker-follow-up-placement'
import { requireWorkerAuthority } from './placement/worker-placement-topology'

type StartingAuthority = Parameters<OrchestrationDb['prepareStartingWorkerAuthority']>[0]

/** Binds the placed terminal as its worker's own. Adopting a chat this host runs binds it in the
 *  chat's lane, as a Dispatch to it does, so a guarded change there commits first or sees it. */
export function workerStartTerminalBinding(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  handle: string
  authority: ReturnType<typeof placedWorkerParty>['authority']
  external: boolean
  retained: { assertStarting: (dispatchId: string) => void } | undefined
  binding: Omit<
    StartingAuthority,
    'handle' | 'paneKey' | 'processIncarnation' | 'terminalOwnership'
  >
}): { bind: () => void; bindInLane: (deadline: number) => Promise<void> } {
  const { runtime, db, handle, external, retained, binding } = args
  const authority = () => args.authority ?? requireWorkerAuthority(runtime, handle)
  const bindAs = (terminal: ReturnType<typeof authority>): void =>
    db.prepareStartingWorkerAuthority({
      ...binding,
      handle,
      ...terminal,
      terminalOwnership: external ? 'external' : 'created'
    })
  const bind = (): void =>
    retained ? retained.assertStarting(binding.dispatchId) : bindAs(authority())
  return {
    bind,
    bindInLane: async (deadline) => {
      if (retained || !external) {
        return bind()
      }
      const terminal = authority()
      await writeInDispatchAssigneeLane(
        { handle, processIncarnation: terminal.processIncarnation },
        deadline,
        () => bindAs(terminal)
      )
    }
  }
}
