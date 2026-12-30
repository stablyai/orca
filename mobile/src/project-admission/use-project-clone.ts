import { useId, useRef, useState, useSyncExternalStore } from 'react'
import type { MobileWorkspaceRepo } from '../new-workspace/creation/forms/new-worktree-modal-types'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { CloneJob } from './add-project-flow-types'
import {
  cancelHostProjectClone,
  cloneHostProject,
  type CancelHostProjectCloneOutcome,
  type CloneTarget
} from './project-admission-operations'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'
import { createListenerSet } from '../../../src/shared/collections/listener-set'
import { errorMessage } from '../../../src/shared/errors/error-message'

type CancellableCloneTarget = {
  scope: string
  hostKey: string
  operationId: string
  name: string
  destination: string
  cancelling: boolean
  unconfirmed: boolean
  /** Host already confirmed this operation finished while the clone RPC was still in flight. */
  finishedObserved: boolean
}

// A lost clone can outlive its drawer. Keep its cancellation details, never its client or URL.
const MAX_LOST_CLONES = 64
let lostClones: readonly CancellableCloneTarget[] = []
const listeners = createListenerSet()

function publishLost(next: readonly CancellableCloneTarget[]): void {
  lostClones = next
  listeners.notify()
}

export function useProjectClone<Tag>(
  cloneScope: string | undefined,
  hosts: readonly ProjectAdmissionHost[],
  hostKey: string | undefined,
  onLanded: (
    repo: MobileWorkspaceRepo,
    host: ProjectAdmissionHost,
    tag: Tag | undefined,
    startedIn: number
  ) => void
) {
  const failedCloneTag = useRef<Tag | undefined>(undefined)
  const [cloneJob, setCloneJob] = useState<CloneJob>({ status: 'idle' })

  const activeClone = useRef<{ cancelTarget: CancellableCloneTarget | null } | null>(null)
  const localScope = useId()
  const scope = cloneScope ?? localScope
  const [running, setRunning] = useState<CancellableCloneTarget | null>(null)
  const lost = useSyncExternalStore(listeners.subscribe, () => lostClones)
  const current =
    cloneJob.status === 'lost'
      ? lost.find((target) => target.scope === scope && target.operationId === cloneJob.operationId)
      : running
  const job: CloneJob =
    cloneJob.status === 'lost' && cloneJob.operationId && !current ? { status: 'idle' } : cloneJob
  const owner = job.status === 'cloning' || job.status === 'lost' ? job.hostKey : hostKey

  async function runClone(
    cloneHost: ProjectAdmissionHost,
    name: string,
    target: CloneTarget,
    cloneTag: Tag | undefined,
    startedIn: number
  ) {
    if (activeClone.current) {
      return
    }
    const operationId = cloneHost.supportsCloneCancel ? randomV4Uuid() : undefined
    const cancelTarget: CancellableCloneTarget | null = operationId
      ? {
          scope,
          hostKey: cloneHost.key,
          name,
          destination: target.destination,
          operationId,
          cancelling: false,
          unconfirmed: false,
          finishedObserved: false
        }
      : null
    const attempt = { cancelTarget }
    activeClone.current = attempt
    setRunning(cancelTarget)
    setCloneJob({ status: 'cloning', name, startedAt: Date.now(), hostKey: cloneHost.key })
    try {
      const repo = await cloneHostProject(cloneHost.client, target, operationId)
      if (activeClone.current !== attempt) {
        return
      }
      activeClone.current = null
      setRunning(null)
      setCloneJob({ status: 'idle' })
      if (repo) {
        onLanded(repo, cloneHost, cloneTag, startedIn)
      }
    } catch (error) {
      if (activeClone.current !== attempt) {
        return
      }
      activeClone.current = null
      setRunning(null)
      failedCloneTag.current = cloneTag
      if (isRpcDeliveryUnknown(error)) {
        if (attempt.cancelTarget?.finishedObserved) {
          // Host already confirmed this operation is no longer running; do not trap the user in `lost`.
          setCloneJob({ status: 'idle' })
        } else {
          if (attempt.cancelTarget) {
            publishLost([...lostClones, attempt.cancelTarget].slice(-MAX_LOST_CLONES))
          }
          setCloneJob({ status: 'lost', name, hostKey: cloneHost.key, operationId })
        }
      } else {
        setCloneJob({
          status: 'failed',
          name,
          error: errorMessage(error),
          retry: { host: cloneHost, target }
        })
      }
    }
  }

  // A reply may be lost while Cancel is in flight. Update only the attempt that was tapped.
  function updateCancellation(
    from: CancellableCloneTarget,
    next: CancellableCloneTarget | null
  ): boolean {
    const active = activeClone.current
    if (active?.cancelTarget === from) {
      if (next) {
        active.cancelTarget = next
      } else {
        activeClone.current = null
        setCloneJob({ status: 'idle' })
      }
      setRunning(next)
    } else if (lostClones.includes(from)) {
      publishLost(
        next
          ? lostClones.map((entry) => (entry === from ? next : entry))
          : lostClones.filter((entry) => entry !== from)
      )
    } else {
      return false
    }
    return true
  }

  async function cancelClone(target: CancellableCloneTarget): Promise<void> {
    const host = hosts.find((candidate) => candidate.key === target.hostKey)
    if (!host || target.scope !== scope || target.hostKey !== owner || target.cancelling) {
      return
    }
    const pending = { ...target, cancelling: true, unconfirmed: false }
    if (!updateCancellation(target, pending)) {
      return
    }
    let outcome: CancelHostProjectCloneOutcome
    try {
      outcome = await cancelHostProjectClone(host.client, target.operationId)
    } catch {
      outcome = 'unconfirmed'
    }
    const finished = outcome === 'finished'
    if (outcome === 'cancelled' || (finished && activeClone.current?.cancelTarget !== pending)) {
      updateCancellation(pending, null)
    } else {
      updateCancellation(pending, {
        ...target,
        unconfirmed: outcome === 'unconfirmed',
        finishedObserved: finished || target.finishedObserved
      })
    }
  }

  async function retry(startedIn: number): Promise<void> {
    if (cloneJob.status === 'failed') {
      await runClone(
        cloneJob.retry.host,
        cloneJob.name,
        cloneJob.retry.target,
        failedCloneTag.current,
        startedIn
      )
    }
  }

  return {
    job,
    setJob: setCloneJob,
    start: runClone,
    retry,
    cancel: cancelClone,
    cancellation: current,
    owner,
    lost: lost.filter((target) => target.scope === scope && target.hostKey === owner)
  }
}
