import { useId, useRef, useState, useSyncExternalStore } from 'react'
import type { MobileWorkspaceRepo } from '../new-workspace/creation/forms/new-worktree-modal-types'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { CloneJob, CloneRequest } from './add-project-flow-types'
import {
  cancelHostProjectClone,
  cloneHostProject,
  type CancelHostProjectCloneOutcome
} from './project-admission-operations'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'
import { createListenerSet } from '../../../src/shared/collections/listener-set'
import { errorMessage } from '../../../src/shared/errors/error-message'

type CancellableCloneTarget = {
  scope: string
  hostKey: string
  operationId: string
  displayPath: string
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
  // Only a retained Cancel row can take the place of a lost-clone notice on another computer.
  const job: CloneJob =
    cloneJob.status === 'lost' && cloneJob.operationId && (cloneJob.hostKey !== hostKey || !current)
      ? { status: 'idle' }
      : cloneJob

  function cancelHost(target: CancellableCloneTarget) {
    return target.scope === scope
      ? hosts.find((host) => host.key === target.hostKey && host.supportsCloneCancel)
      : undefined
  }

  const cancellation = job.status !== 'idle' && current && cancelHost(current) ? current : null

  async function runClone(request: CloneRequest, cloneTag: Tag | undefined, startedIn: number) {
    if (activeClone.current) {
      return
    }
    const { host: cloneHost, name, target, displayPath } = request
    const operationId = cloneHost.supportsCloneCancel ? randomV4Uuid() : undefined
    const cancelTarget: CancellableCloneTarget | null = operationId
      ? {
          scope,
          hostKey: cloneHost.key,
          displayPath,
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
          error: errorMessage(error),
          retry: request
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
    const host = cancelHost(target)
    if (!host || target.cancelling) {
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

  const retry =
    job.status === 'failed' && job.retry.host.key === hostKey
      ? (startedIn: number) => runClone(job.retry, failedCloneTag.current, startedIn)
      : null

  return {
    job,
    setJob: setCloneJob,
    start: runClone,
    retry,
    cancel: cancelClone,
    cancellation,
    owner: job.status === 'cloning' || job.status === 'lost' ? job.hostKey : hostKey,
    lost: lost.flatMap((target) => {
      const host = cancelHost(target)
      return host && target !== cancellation ? [{ target, hostLabel: host.label }] : []
    })
  }
}
