import type { ProfileStateDomainReplacement } from '../../loading-store/profile-writing/profile-state-authority'
import type { ProfileStateDomainPatch } from '../documents/profile-state-domain-patches'
import { ProfileStateWriterConnection } from './profile-state-writer-connection'
import './profile-state-writer-worker-path'
import { ProfileStateWriterError } from './profile-state-writer-errors'
import {
  AUTOMATION_RUN_SNAPSHOT_MISS,
  type AutomationRunDelta,
  type AutomationRunPersistedBase
} from './profile-state-writer-protocol'
import { automationRunSegments, serializeAutomationRun } from './profile-state-writer-run-delta'

export type AutomationRunSnapshotSeed = {
  persisted: AutomationRunPersistedBase
  runs: readonly unknown[]
}

export class ProfileStateWriteWorkerClient extends ProfileStateWriterConnection {
  /** The run history the writer committed last, by object identity; the writer holds or can rehydrate its rows. */
  private runSnapshot:
    | { id?: number; persisted?: AutomationRunPersistedBase; runs: readonly unknown[] }
    | undefined
  private nextRunSnapshot = 1

  seedAutomationRunSnapshot(persisted: AutomationRunPersistedBase, runs: readonly unknown[]): void {
    this.runSnapshot = { persisted, runs: Array.from(runs) }
  }

  get committedAutomationRunSnapshot(): AutomationRunSnapshotSeed | undefined {
    return this.runSnapshot?.persisted
      ? { persisted: this.runSnapshot.persisted, runs: this.runSnapshot.runs }
      : undefined
  }

  assertWritable(): void {
    this.assertDispatchable()
  }

  writeSerializedState(payload: Buffer): Promise<number> {
    this.runSnapshot = undefined
    return this.dispatch({ command: 'write-state', payload }).then((response) => response.revision)
  }

  writeCompleteSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    patches?: readonly ProfileStateDomainPatch[]
  ): Promise<number> {
    this.runSnapshot = undefined
    return this.dispatch({
      command: 'write-complete',
      replacements,
      ...(patches?.length ? { patches } : {})
    }).then((response) => response.revision)
  }

  writeSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    patches?: readonly ProfileStateDomainPatch[]
  ): Promise<number> {
    if (replacements.some(({ domain }) => domain === 'automationRuns')) {
      this.runSnapshot = undefined
    }
    return this.dispatch({
      command: 'write-domains',
      replacements,
      ...(patches?.length ? { patches } : {})
    }).then((response) => response.revision)
  }

  writeSerializedAutomationRuns(
    replacements: readonly ProfileStateDomainReplacement[],
    runs: readonly unknown[],
    patches?: readonly ProfileStateDomainPatch[]
  ): Promise<number> {
    try {
      this.assertDispatchable()
      const base = this.runSnapshot
      this.runSnapshot = undefined
      const history = { id: this.nextRunSnapshot++, runs: Array.from(runs) }
      const write = (runsCommand: { runPayloads: string[] } | { runDelta: AutomationRunDelta }) =>
        this.dispatch({
          command: 'write-automation',
          replacements,
          ...runsCommand,
          runSnapshot: history.id,
          ...(patches?.length ? { patches } : {})
        })
      const writeAll = () => write({ runPayloads: history.runs.map(serializeAutomationRun) })
      const canDelta = base !== undefined && (base.id !== undefined || base.persisted !== undefined)
      const written = canDelta
        ? write({
            runDelta: {
              ...(base.id !== undefined ? { base: base.id } : {}),
              ...(base.persisted !== undefined ? { persistedBase: base.persisted } : {}),
              segments: automationRunSegments(base.runs, history.runs)
            }
          }).catch((error: unknown) =>
            // The writer dropped its copy and could not rehydrate from SQLite, so send it all.
            error instanceof ProfileStateWriterError && error.code === AUTOMATION_RUN_SNAPSHOT_MISS
              ? writeAll()
              : Promise.reject(error)
          )
        : writeAll()
      return written.then((response) => {
        this.runSnapshot = {
          id: history.id,
          ...(response.automationRunsBase ? { persisted: response.automationRunsBase } : {}),
          runs: history.runs
        }
        return response.revision
      })
    } catch (error) {
      return Promise.reject(error)
    }
  }

  assertCurrentRevision(): Promise<number> {
    return this.dispatch({ command: 'assert-revision' }).then((response) => response.revision)
  }

  writeJsonExport(targetPath: string): Promise<number> {
    return this.dispatch({ command: 'export-json', targetPath }).then(
      (response) => response.exportedRevision ?? response.revision
    )
  }

  writeLatestJsonExport(dataFile: string): Promise<number | undefined> {
    return this.dispatch({ command: 'export-latest', targetPath: dataFile }).then(
      (response) => response.exportedRevision ?? undefined
    )
  }
}
