import { useRef, useState } from 'react'
import type { MobileWorkspaceRepo } from '../new-workspace/creation/forms/new-worktree-modal-types'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import type { CloneJob } from './add-project-flow-types'
import {
  admissionErrorMessage,
  cancelHostProjectClone,
  cloneHostProject,
  type CloneTarget
} from './project-admission-operations'
import type { ProjectAdmissionHost } from './use-project-admission-hosts'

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

  const activeClone = useRef<{
    host: ProjectAdmissionHost
    operationId?: string
    cancelling: boolean
  } | null>(null)
  const [cancellingClone, setCancellingClone] = useState(false)
  const [cloneCancelUnconfirmed, setCloneCancelUnconfirmed] = useState(false)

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
    const attempt = { host: cloneHost, operationId, cancelling: false }
    activeClone.current = attempt
    setCloneCancelUnconfirmed(false)
    setCloneJob({ status: 'cloning', name, startedAt: Date.now(), canCancel: !!operationId })
    try {
      const repo = await cloneHostProject(cloneHost.client, target, operationId)
      if (activeClone.current !== attempt) {
        return
      }
      setCloneJob({ status: 'idle' })
      if (repo) {
        onLanded(repo, cloneHost, cloneTag, startedIn)
      }
    } catch (error) {
      if (activeClone.current !== attempt) {
        return
      }
      failedCloneTag.current = cloneTag
      // Git may still be writing there, so Retry would only find the folder taken.
      setCloneJob(
        isRpcDeliveryUnknown(error)
          ? { status: 'lost', name }
          : {
              status: 'failed',
              name,
              error: admissionErrorMessage(error),
              retry: { host: cloneHost, target }
            }
      )
    } finally {
      if (activeClone.current === attempt) {
        activeClone.current = null
        setCancellingClone(false)
        setCloneCancelUnconfirmed(false)
      }
    }
  }

  async function cancelClone(): Promise<void> {
    const attempt = activeClone.current
    if (!attempt?.operationId || attempt.cancelling) {
      return
    }
    attempt.cancelling = true
    setCancellingClone(true)
    setCloneCancelUnconfirmed(false)
    let cancelled: boolean
    try {
      cancelled = await cancelHostProjectClone(attempt.host.client, attempt.operationId)
    } catch {
      cancelled = false
    }
    if (activeClone.current !== attempt) {
      return
    }
    attempt.cancelling = false
    setCancellingClone(false)
    if (cancelled) {
      activeClone.current = null
      setCloneJob({ status: 'idle' })
    } else {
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
    setJob: setCloneJob,
    start: runClone,
    retry,
    cancel: cancelClone,
    cancelling: cancellingClone,
    cancelUnconfirmed: cloneCancelUnconfirmed
  }
}
