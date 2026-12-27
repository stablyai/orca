import { useRef, useState } from 'react'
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
import { errorMessage } from '../../../src/shared/errors/error-message'

type CancellableCloneTarget = {
  host: ProjectAdmissionHost
  operationId: string
  cancelling: boolean
  /** Host already confirmed this operation finished while the clone RPC was still in flight. */
  finishedObserved: boolean
}

export function useProjectClone<Tag>(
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
  // Kept across `lost` (e.g. 10-minute RPC timeout) so the user can still cancel the host clone.
  const cancellableClone = useRef<CancellableCloneTarget | null>(null)
  const [cancellingClone, setCancellingClone] = useState(false)
  const [cloneCancelUnconfirmed, setCloneCancelUnconfirmed] = useState(false)

  function setJob(next: CloneJob): void {
    if (next.status === 'idle' && !activeClone.current) {
      cancellableClone.current = null
      setCancellingClone(false)
      setCloneCancelUnconfirmed(false)
    }
    setCloneJob(next)
  }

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
      ? { host: cloneHost, operationId, cancelling: false, finishedObserved: false }
      : null
    const attempt = { cancelTarget }
    activeClone.current = attempt
    cancellableClone.current = cancelTarget
    setCancellingClone(false)
    setCloneCancelUnconfirmed(false)
    setCloneJob({ status: 'cloning', name, startedAt: Date.now(), canCancel: !!operationId })
    try {
      const repo = await cloneHostProject(cloneHost.client, target, operationId)
      if (activeClone.current !== attempt) {
        return
      }
      activeClone.current = null
      cancellableClone.current = null
      setCancellingClone(false)
      setCloneCancelUnconfirmed(false)
      setCloneJob({ status: 'idle' })
      if (repo) {
        onLanded(repo, cloneHost, cloneTag, startedIn)
      }
    } catch (error) {
      if (activeClone.current !== attempt) {
        return
      }
      activeClone.current = null
      failedCloneTag.current = cloneTag
      if (isRpcDeliveryUnknown(error)) {
        if (attempt.cancelTarget?.finishedObserved) {
          // Host already confirmed this operation is no longer running; do not trap the user in `lost`.
          cancellableClone.current = null
          setCancellingClone(false)
          setCloneCancelUnconfirmed(false)
          setCloneJob({ status: 'idle' })
        } else {
          // Git may still be writing there, so Retry would only find the folder taken, but Cancel still applies.
          setCloneJob({ status: 'lost', name, canCancel: !!operationId })
        }
      } else {
        cancellableClone.current = null
        setCancellingClone(false)
        setCloneCancelUnconfirmed(false)
        setCloneJob({
          status: 'failed',
          name,
          error: errorMessage(error),
          retry: { host: cloneHost, target }
        })
      }
    }
  }

  async function cancelClone(): Promise<void> {
    const target = cancellableClone.current
    if (!target || target.cancelling) {
      return
    }
    target.cancelling = true
    setCancellingClone(true)
    setCloneCancelUnconfirmed(false)
    let outcome: CancelHostProjectCloneOutcome
    try {
      outcome = await cancelHostProjectClone(target.host.client, target.operationId)
    } catch {
      outcome = 'unconfirmed'
    }
    if (cancellableClone.current !== target) {
      return
    }
    target.cancelling = false
    setCancellingClone(false)
    const rpcStillInFlight = activeClone.current?.cancelTarget === target
    if (outcome === 'cancelled' || (outcome === 'finished' && !rpcStillInFlight)) {
      if (rpcStillInFlight) {
        activeClone.current = null
      }
      cancellableClone.current = null
      setCloneJob({ status: 'idle' })
    } else if (outcome === 'finished') {
      // Keep cancellableClone active while the clone RPC is still in flight so Cancel remains retryable.
      target.finishedObserved = true
    } else if (outcome === 'unconfirmed') {
      setCloneCancelUnconfirmed(true)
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
    job: cloneJob,
    setJob,
    start: runClone,
    retry,
    cancel: cancelClone,
    cancelling: cancellingClone,
    cancelUnconfirmed: cloneCancelUnconfirmed
  }
}
