import { createHash } from 'node:crypto'

export type HwRunPrincipal = Readonly<{ issuer: string; subject: string }>
export type HwRunProjectState = 'active' | 'paused' | 'revoked'
export type HwRunReceipt = Readonly<{ runId: string; taskId: string; dispatchId: string }>
type OwnedJob = Readonly<{ owner: HwRunPrincipal; projectRef: string; receipt: HwRunReceipt }>
type AdmissionInputs = {
  allowedPrincipal: HwRunPrincipal
  projectState: (principal: HwRunPrincipal, nativeRepoId: string) => HwRunProjectState | undefined
  nativeRepoIds: () => readonly string[]
  ownedJob: (jobId: string) => OwnedJob | undefined
}
type JobAction = 'status' | 'result' | 'cancel' | 'send'

const PROJECT_REF = /^[a-f0-9]{64}$/
const ID = /^[A-Za-z0-9_-]{1,80}$/

function samePrincipal(a: HwRunPrincipal, b: HwRunPrincipal): boolean {
  return a.issuer === b.issuer && a.subject === b.subject
}

export function hwRunProjectRef(nativeRepoId: string): string {
  return createHash('sha256').update('orca-repo\0').update(nativeRepoId).digest('hex')
}

export function createHwRunAdmission(inputs: AdmissionInputs) {
  const allowedPrincipal = { ...inputs.allowedPrincipal }

  function resolveProject(principal: HwRunPrincipal, ref: string, readOnly: boolean) {
    if (!samePrincipal(principal, allowedPrincipal) || !PROJECT_REF.test(ref)) {
      return undefined
    }
    const matches = inputs
      .nativeRepoIds()
      .filter((id) => id.length > 0 && hwRunProjectRef(id) === ref)
    if (matches.length !== 1) {
      return undefined
    }
    const state = inputs.projectState(principal, matches[0])
    return state === 'active' || (readOnly && state === 'paused') ? matches[0] : undefined
  }

  return {
    start(principal: HwRunPrincipal, ref: string) {
      return resolveProject(principal, ref, false)
    },
    job(principal: HwRunPrincipal, action: JobAction, jobId: string, claimed: HwRunReceipt) {
      if (
        !samePrincipal(principal, allowedPrincipal) ||
        !ID.test(jobId) ||
        (action !== 'status' && action !== 'result' && action !== 'cancel' && action !== 'send')
      ) {
        return undefined
      }
      const job = inputs.ownedJob(jobId)
      if (
        !job ||
        !samePrincipal(principal, job.owner) ||
        job.receipt.runId !== claimed.runId ||
        job.receipt.taskId !== claimed.taskId ||
        job.receipt.dispatchId !== claimed.dispatchId
      ) {
        return undefined
      }
      const readOnly = action === 'status' || action === 'result'
      const nativeRepoId = resolveProject(principal, job.projectRef, readOnly)
      return nativeRepoId === undefined ? undefined : { nativeRepoId, receipt: { ...job.receipt } }
    }
  }
}
