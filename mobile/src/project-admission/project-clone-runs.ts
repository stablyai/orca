import { errorMessage } from '../../../src/shared/errors/error-message'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { isWriteUnconfirmed } from '../transport/rpc/remembered-write'
import type { CloneJob } from './add-project-flow-types'
import {
  cancelHostProjectClone,
  cloneHostProject,
  type CloneTarget
} from './project-admission-operations'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'

type PendingClone = {
  job: Extract<CloneJob, { status: 'cloning' | 'lost' }>
  host: ProjectAdmissionHost
  cancelling: boolean
  cancelUnconfirmed: boolean
}

type CloneRun = {
  view: PendingClone
  operationId: string | undefined
  finishedObserved: boolean
}

/** The drawer can go away while the paired host still owns the clone. */
export class ProjectCloneRuns {
  private readonly runs = new Map<string, CloneRun>()
  private readonly listeners = new Set<() => void>()

  get(scope: string): PendingClone | null {
    return this.runs.get(scope)?.view ?? null
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private publish(): void {
    this.listeners.forEach((listener) => listener())
  }

  private patch(run: CloneRun, patch: Partial<PendingClone>): void {
    run.view = { ...run.view, ...patch }
    this.publish()
  }

  private clear(scope: string): void {
    this.runs.delete(scope)
    this.publish()
  }

  async start(scope: string, host: ProjectAdmissionHost, name: string, target: CloneTarget) {
    if (this.runs.has(scope)) {
      return null
    }
    const operationId = host.supportsCloneCancel ? randomV4Uuid() : undefined
    const run: CloneRun = {
      operationId,
      finishedObserved: false,
      view: {
        host,
        job: { status: 'cloning', name, startedAt: Date.now(), canCancel: !!operationId },
        cancelling: false,
        cancelUnconfirmed: false
      }
    }
    this.runs.set(scope, run)
    this.publish()
    try {
      const repo = await cloneHostProject(host.client, target, operationId)
      if (this.runs.get(scope) !== run) {
        return null
      }
      this.clear(scope)
      return repo ? { repo } : null
    } catch (error) {
      if (this.runs.get(scope) !== run) {
        return null
      }
      if (isWriteUnconfirmed(error)) {
        const job = { status: 'lost' as const, name, canCancel: !!operationId }
        if (operationId && !run.finishedObserved) {
          this.patch(run, { job })
          return null
        }
        this.clear(scope)
        return run.finishedObserved ? null : { job }
      }
      this.clear(scope)
      return {
        job: {
          status: 'failed' as const,
          name,
          error: errorMessage(error),
          retry: { host, target }
        }
      }
    }
  }

  async cancel(scope: string, hosts: readonly ProjectAdmissionHost[]): Promise<void> {
    const run = this.runs.get(scope)
    if (!run?.operationId || run.view.cancelling) {
      return
    }
    // Reconnect can replace the client, but a newly selected computer never owns this operation.
    const owner = run.view.host
    const client = hosts.find((host) => host.key === owner.key)?.client ?? owner.client
    this.patch(run, { cancelling: true, cancelUnconfirmed: false })
    const outcome = await cancelHostProjectClone(client, run.operationId).catch(
      () => 'unconfirmed' as const
    )
    if (this.runs.get(scope) !== run) {
      return
    }
    if (outcome === 'cancelled' || (outcome === 'finished' && run.view.job.status === 'lost')) {
      this.clear(scope)
      return
    }
    if (outcome === 'finished') {
      // The pending clone reply can still identify the project that landed.
      run.finishedObserved = true
    }
    this.patch(run, { cancelling: false, cancelUnconfirmed: outcome === 'unconfirmed' })
  }
}

export const projectCloneRuns = new ProjectCloneRuns()
